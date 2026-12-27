import { localDay, terms } from '@alrai/kit'
import { selectVersions } from './dates.ts'
import type { Fact, Query } from './types.ts'

const units: Record<string, string> = { '£': 'GBP', '€': 'EUR', '$': 'USD' }
const codes = new Set(Intl.supportedValuesOf('currency'))

const common = new Set(['USD', 'EUR', 'GBP', 'CHF'])

export function currencies(text: string, known?: ReadonlySet<string>) {
  // ALL, TOP and TRY are valid ISO codes but ordinary words in lowercase.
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

export function sameAmount(fact: Fact, text: string) {
  const units = currencies(text)
  if (!fact.amount || units.length && fact.currency && !units.includes(fact.currency)) return false
  const amounts = numbers(text).filter(n => !n.unit).map(n => n.amount)
  const amount = fact.amount.replace(/^-/, '')
  if (amounts.includes(amount)) return true
  // An approved edit can retain the original operands instead of the
  // computed total. Only trust the exact formula written by Alrai.
  const parts = fact.text.match(/ — (\d+) × (.+) = (.+)$/)
  if (!parts) return false
  const unit = numbers(parts[2]!)[0]?.amount
  return !!unit && BigInt(parts[1]!) * BigInt(unit) === BigInt(amount) &&
    amounts.includes(minor(parts[1]!)) && amounts.includes(unit)
}

export function itemized(message: string, parts: string[]) {
  const amounts = parts.map(minor)
  if (amounts.length < 2 || amounts.some(n => !n)) return false
  const total = amounts.reduce((sum, n) => sum + BigInt(n!), 0n)
  return numbers(message).some(n => n.amount === String(total) && !n.unit)
}

// A monthly report covers at most the days elapsed when it was given.
export function paymentWindow(f: Pick<Fact, 'key' | 'validFrom' | 'created'>) {
  const month = f.key.match(/^\S+ (\d{4}-\d\d) /)?.[1]
  const from = localDay(f.validFrom)
  if (!month) return { from, until: from, month }
  const last = new Date(month + '-01T12:00:00')
  last.setMonth(last.getMonth() + 1, 0)
  const until = localDay(f.created).startsWith(month) ? localDay(f.created) : localDay(last.toISOString())
  return { from, until, month }
}

export function calculation(query: Query, versions: Fact[], at: string, message: string, currency: string, reviewed?: Set<string>) {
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
  if (query.operation !== 'income' && query.operation !== 'gross' && query.operation !== 'expense') return
  if (query.from === '' || query.until === '') return { answer: 'Which dates should I use?', ids: [] }
  const subject = query.subject?.toLowerCase()
  const topic = query.scope === 'topic'
  const matches = new Set(query.matches)
  const transfers = facts.filter(f => f.kind === 'payment' && f.amount &&
    (f.flow === query.operation || query.operation === 'expense' && f.flow === 'refund' ||
      query.operation === 'gross' && f.flow === 'income' && !f.amount.startsWith('-')))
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
  const partial: Fact[] = []
  const inPeriod = (f: Fact) => {
    const { from, until } = paymentWindow(f)
    if (query.from && query.from > until || query.until && query.until < from) return false
    if (query.from && query.from > from || query.until && query.until < until) {
      partial.push(f)
      return false
    }
    return true
  }
  // An ID missing from the prompt cannot be classified as unrelated.
  // Check coverage against the ledger again after same-turn changes.
  if (topic && transfers.some(f => {
    if (reviewed?.has(f.id)) return false
    const { from, until } = paymentWindow(f)
    return (!query.from || query.from <= until) && (!query.until || query.until >= from)
  })) return { answer: 'I couldn’t check every payment in that category. Could you narrow the date range?', ids: [] }
  const items = transfers.filter(f => (topic ? matches.has(f.id) : party(f)) && inPeriod(f))
  if (partial.length) {
    const { from, until } = paymentWindow(partial[0]!)
    return { answer: 'That period covers only part of the sales reported for ' + from + ' to ' + until +
      '. How much fell inside the requested dates?', ids: partial.map(f => f.id) }
  }
  // A started subscription establishes a price, not proof of a charge.
  const rates = topic && query.operation === 'expense' ? facts.filter(f =>
    matches.has(f.id) && f.kind === 'rate' && f.amount && inPeriod(f) &&
    !items.some(p => sameAmount(p, f.text) &&
      terms(p.text).some(w => w.length >= 4 && !/\d/.test(w) && terms(f.text).includes(w)))) : []
  if (topic && !items.length && !rates.length) {
    return { answer: 'I couldn’t verify which payments belong to that category.', ids: [] }
  }
  const totals = new Map<string, bigint>()
  for (const f of items) {
    const unit = f.currency || currency
    totals.set(unit, (totals.get(unit) ?? 0n) + (f.flow === 'refund' ? -1n : 1n) * BigInt(f.amount!))
  }
  const formatted = () => [...totals].map(([unit, amount]) => display(amount, unit)).join(' / ')
  const label = query.operation === 'gross' ? 'Gross ' :
    query.operation === 'income' || items.some(f => f.flow === 'refund') ? 'Net ' : ''
  const lines = [totals.size ? label + formatted() : 'I don’t have any matching payments to total.']
  if (rates.length) {
    for (const f of rates) {
      const unit = f.currency || currency
      totals.set(unit, (totals.get(unit) ?? 0n) + BigInt(f.amount!))
    }
    lines.push('Including unconfirmed charges: ' + formatted())
  }
  for (const f of items) {
    let text = measureText(f, currency)
    if (f.flow === 'refund' || f.amount!.startsWith('-')) {
      const value = display(f.amount!.replace(/^-/, ''), f.currency || currency)
      const signed = '−' + value
      if (!text.includes(signed)) text = text.includes(value) ? text.replace(value, signed) : signed + ' — ' + text
    }
    const { from, until, month } = paymentWindow(f)
    const date = month ? from + ' to ' + until : from
    lines.push('• ' + (text.startsWith(date) ? text : date + ' — ' + text))
  }
  for (const f of rates) lines.push('Charge unconfirmed: ' + measureText(f, currency))
  return { answer: lines.join('\n'), ids: [...items, ...rates].map(f => f.id) }
}
