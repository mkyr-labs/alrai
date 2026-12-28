import { localDay, terms } from '@alrai/kit'
import { period, selectVersions } from './dates.ts'
import type { Context, Fact, Query } from './types.ts'

const units: Record<string, string> = { '£': 'GBP', '€': 'EUR', '$': 'USD' }
const codes = new Set(Intl.supportedValuesOf('currency'))
const common = new Set(['USD', 'EUR', 'GBP', 'CHF'])

export function currencies(text: string, known?: ReadonlySet<string>) {
  // ALL, TOP and TRY are valid ISO codes. In lowercase only accept a
  // familiar code next to a number, including the member's own currencies.
  const tokens = text.match(/[£€$]|\b[A-Z]{3}\b|(?<=\d\s*)[a-zA-Z]{3}\b|\b[a-zA-Z]{3}(?=\s*\d)/g) ?? []
  return [...new Set(tokens.filter(u => u === u.toUpperCase() || common.has(u.toUpperCase()) || known?.has(u.toUpperCase()))
    .map(u => units[u] ?? u.toUpperCase()).filter(u => codes.has(u)))]
}

export function currencyFor(facts: Fact[]) {
  const preference = facts.find(f => f.kind === 'currency' && f.currency)
  if (preference) return preference.currency!
  const known = new Set(facts.map(f => f.currency).filter(Boolean))
  return known.size === 1 ? [...known][0]! : ''
}

// Parse punctuation, never the meaning of the surrounding sentence. Canonical
// integer strings survive both SQLite and JSON without any precision loss.
export function minor(input: string) {
  const value = input.replace(/[£€$\s]/g, '')
  if (!/^(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?$/.test(value) || value.length > 30) return
  const fraction = value.match(/[.,](\d{1,2})$/)?.[1] ?? ''
  const whole = (fraction ? value.slice(0, -fraction.length - 1) : value).replace(/[.,]/g, '')
  return BigInt(whole + fraction.padEnd(2, '0')).toString()
}

export function numbers(text: string) {
  return [...text.matchAll(/\d+(?:[.,]\d+)*/g)].map(m => {
    const suffix = text.slice(m.index + m[0].length)
    const unit = suffix.match(/^(?:\s*(%|(?:mm|cm|km|kg|mg|ml|gb|mb|pm|am)\b)|([\p{L}]+))/iu)
    return { raw: m[0], amount: minor(m[0]), unit: (unit?.[1] ?? unit?.[2] ?? '').toLowerCase() }
  })
}

export function display(amount: string | bigint, currency = ''): string {
  const symbol = Object.keys(units).find(u => units[u] === currency) ?? (currency ? currency + ' ' : '')
  if (BigInt(amount) < 0n) return '−' + display(-BigInt(amount), currency)
  const cents = BigInt(amount)
  return symbol + (cents / 100n).toLocaleString('en-GB') + (cents % 100n ? '.' + String(cents % 100n).padStart(2, '0') : '')
}

export function measureText(f: Pick<Fact, 'text' | 'amount' | 'currency'>, fallback: string) {
  const currency = f.currency || fallback
  if (!f.amount || !currency || currencies(f.text).length) return f.text
  const value = numbers(f.text).find(v => v.amount === f.amount && !v.unit)
  return value ? f.text.replace(value.raw, display(f.amount, currency)) : f.text
}

export function sameAmount(fact: Pick<Fact, 'amount' | 'currency'>, text: string) {
  const units = currencies(text)
  if (!fact.amount || units.length && fact.currency && !units.includes(fact.currency)) return false
  const amounts = numbers(text).filter(n => !n.unit).map(n => n.amount)
  const amount = fact.amount.replace(/^-/, '')
  return amounts.includes(amount)
}

export const financeNotice = 'Payment totals will be available later with the Finance plugin.'

// A provider may give a figure instead of the payment lookup marker.
// Check for a new monetary amount, never an unrelated time, date or count.
export function possibleTotal(question: string, draft: string, facts: Context['facts'], at: string) {
  if (!/[?？]/.test(question) || !/\d/.test(draft) || !currencies(draft).length) return false
  // Don't mistake an estimate or a writing task for a payment question.
  // Look for a period, a named party or receipts cited in the answer.
  const range = period(question, at, true)
  const payments = facts.filter(f => f.kind === 'payment' &&
    (!range?.from || localDay(f.validFrom) >= range.from) && (!range?.until || localDay(f.validFrom) <= range.until))
  if (!range && !payments.some(f => f.person && question.toLowerCase().includes(f.person.toLowerCase()) ||
    f.amount && sameAmount(f, draft))) return false
  for (const match of draft.matchAll(/(?:[£€$]|\b[A-Z]{3})\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:[£€$]|[A-Z]{3}\b)/gi)) {
    const currency = currencies(match[0])[0]
    const amount = numbers(match[0])[0]?.amount
    if (!currency || !amount || numbers(question).some(n => n.amount === amount)) continue
    if (facts.some(f => f.amount === amount || numbers(f.text).some(n => n.amount === amount))) continue
    const flows = payments.filter(f => f.currency === currency).map(f => f.flow)
    if (new Set(flows).size < flows.length) return true
  }
  return false
}

export function answerFromMemory(query: Query, versions: Fact[], at: string, message: string, currency: string) {
  const facts = selectVersions(versions, at, query.until || query.from)
  if (query.operation === 'rate' && query.from) {
    const prices = facts.filter(f => f.kind === 'rate' && f.amount && f.person &&
      (query.subject ? f.person.toLowerCase().includes(query.subject.toLowerCase()) :
        message.toLowerCase().includes(f.person.toLowerCase())) &&
      (f.validUntil || versions.some(v => v.replacedBy === f.id)))
    if (prices.length === 1) {
      const rate = prices[0]!
      return { answer: query.from + ' — ' + measureText(rate, currency), ids: [rate.id] }
    }
  }
  if (query.operation === 'percent') {
    const percentages = facts.filter(f => f.kind === 'percent' && f.amount)
    const percent = percentages[0]
    if (percentages.length === 1 && percent?.amount) return { answer: display(percent.amount) + '%', ids: [percent.id] }
    return
  }
  if (query.operation !== 'income' && query.operation !== 'expense') return
  if (query.from === '' || query.until === '') return { answer: 'Which dates should I use?', ids: [] }
  const subject = query.subject?.toLowerCase()
  const topic = query.scope === 'topic'
  const matches = new Set(query.matches)
  const transfers = facts.filter(f => f.kind === 'payment' && f.amount &&
    (f.flow === query.operation || query.operation === 'expense' && f.flow === 'refund'))
  // A short name can be present in approved wording even if the
  // extracted full name was not in the original quote.
  const party = (f: Fact) => {
    if (!subject || query.scope === 'all') return true
    if (f.person) return f.person.toLowerCase() === subject || f.person.toLowerCase().startsWith(subject + ' ')
    const name = terms(subject).join(' ')
    return !!name && (' ' + terms(f.text).join(' ') + ' ').includes(' ' + name + ' ')
  }
  const items = transfers.filter(f => {
    const day = localDay(f.validFrom)
    return (!query.from || query.from <= day) && (!query.until || query.until >= day) &&
      (topic ? matches.has(f.id) : party(f))
  })
  const lines = items.length ? ['Payments I remember'] : ['I don’t remember any matching payments.']
  for (const f of items) {
    const day = f.key.match(/^\S+ (\d{4}-\d{2}) /)?.[1] ?? localDay(f.validFrom)
    const amount = display(f.amount!.replace(/^-/, ''), f.currency ?? '')
    const action = f.flow === 'refund' ? 'Refund from' : f.amount!.startsWith('-') ? 'Refund to' :
      f.flow === 'income' ? 'From' : 'To'
    const person = f.person || (query.scope === 'party' && query.subject)
    const label = person ? action + ' ' + person : f.flow === 'refund' ? 'Refund received' :
      f.amount!.startsWith('-') ? 'Refund issued' : f.flow === 'income' ? 'Received' : 'Paid'
    const detail = !person && f.flow !== 'refund' && !f.amount!.startsWith('-') &&
      f.text.includes(amount) && numbers(f.text).length === 1 ? f.text : amount + ' — ' + label
    lines.push('• ' + day + ' — ' + detail)
  }
  lines.push(financeNotice)
  return { answer: lines.join('\n'), ids: items.map(f => f.id) }
}
