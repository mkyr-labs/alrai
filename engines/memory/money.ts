import { localDay, terms } from '@alrai/kit'
import { selectVersions } from './dates.ts'
import type { Fact, Query } from './types.ts'

const units: Record<string, string> = { '£': 'GBP', '€': 'EUR', '$': 'USD' }
const codes = new Set(Intl.supportedValuesOf('currency'))

export function currencies(text: string) {
  // Lowercase ISO codes occur in chat. Require a neighbouring number
  // so ordinary words such as "all" do not turn into currency codes.
  const tokens = text.match(/[£€$]|\b[A-Z]{3}\b|(?<=\d\s*)[a-zA-Z]{3}\b|\b[a-zA-Z]{3}(?=\s*\d)/g) ?? []
  return [...new Set(tokens.map(u => units[u] ?? u.toUpperCase()).filter(u => codes.has(u)))]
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

export function sameAmount(fact: Fact, text: string) {
  const units = currencies(text)
  return !!fact.amount &&
    (!units.length || !fact.currency || units.includes(fact.currency)) &&
    numbers(text).some(n => n.amount === fact.amount && !n.unit)
}

export function calculation(query: Query, versions: Fact[], at: string, message: string, currency: string) {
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
    const selected = facts.filter(f => f.amount && (f.kind === 'percent' ||
      f.kind === 'rate' && query.subject && f.person?.toLowerCase().includes(query.subject.toLowerCase())))
    const prices = selected.filter(f => f.kind === 'rate')
    const percentages = selected.filter(f => f.kind === 'percent')
    if (percentages.length !== 1 || prices.length > 1) return
    const rate = prices[0]
    const percent = percentages[0]
    if (percent?.amount && !query.subject && !query.from && !query.until) return { answer: display(percent.amount) + '%', ids: [percent.id] }
    if (!rate?.amount || !percent?.amount) return
    const result = (BigInt(rate.amount) * BigInt(percent.amount) + 5000n) / 10000n
    const unit = rate.currency || currency
    return { answer: display(result, unit) + ' (' + display(percent.amount) + '% × ' + display(rate.amount, unit) + ').',
      ids: [rate.id, percent.id] }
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
    if (query.scope !== 'party') return false
    const name = terms(subject).join(' ')
    return !!name && (' ' + terms(f.text).join(' ') + ' ').includes(' ' + name + ' ')
  }
  if (!query.scope && subject && !transfers.some(party)) return
  if (!query.scope && !subject && terms(message).some(w => {
    if (w.length < 4) return false
    const matches = transfers.filter(f => terms(f.text).includes(w))
    return matches.length && matches.length < transfers.length
  })) return
  const inPeriod = (f: Fact) => {
    const day = localDay(f.validFrom)
    return (!query.from || query.from <= day) && (!query.until || query.until >= day)
  }
  const items = transfers.filter(f => inPeriod(f) && (topic ? matches.has(f.id) : party(f)))
  // A started subscription establishes a price, not proof of a charge.
  const rates = topic && query.operation === 'expense' ? facts.filter(f =>
    matches.has(f.id) && f.kind === 'rate' && f.amount && inPeriod(f)) : []
  if (topic && !items.length && !rates.length) return
  const totals = new Map<string, bigint>()
  for (const f of items) {
    const unit = f.currency || currency
    totals.set(unit, (totals.get(unit) ?? 0n) + (f.flow === 'refund' ? -1n : 1n) * BigInt(f.amount!))
  }
  const total = [...totals].map(([unit, amount]) => display(amount, unit)).join(' / ')
  const lines = items.map(f => '• ' + localDay(f.validFrom) + ' — ' + measureText(f, currency))
  const costs = rates.map(f => 'Charge unconfirmed: ' + measureText(f, currency))
  return { answer: [total || 'I don’t have any matching payments to total.', ...lines, ...costs].join('\n'),
    ids: [...items, ...rates].map(f => f.id) }
}
