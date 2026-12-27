import { localDay } from '@alrai/kit'
import { selectVersions } from './dates.ts'
import type { Fact, Query } from './types.ts'

const units: Record<string, string> = { '£': 'GBP', '€': 'EUR', '$': 'USD' }
const codes = new Set(Intl.supportedValuesOf('currency'))

export function currencies(text: string) {
  return [...new Set((text.match(/[£€$]|\b[A-Z]{3}\b/g) ?? []).map(u => units[u] ?? u).filter(u => codes.has(u)))]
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

export function samePayment(fact: Fact, text: string) {
  const units = currencies(text)
  return fact.kind === 'payment' && !!fact.amount &&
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
  const subject = query.subject?.toLowerCase()
  const items = facts.filter(f => {
    const day = localDay(f.validFrom)
    return f.kind === 'payment' && (f.flow === query.operation || query.operation === 'expense' && f.flow === 'refund') && f.amount &&
      (!subject || f.person?.toLowerCase() === subject || f.person?.toLowerCase().startsWith(subject + ' ')) &&
      (!query.from || query.from <= day) && (!query.until || query.until >= day)
  })
  // A named contact can have a quoted fee without any matching payments.
  // Leave the lookup to recall instead of reporting an unrelated total.
  if (subject && !items.length && facts.some(f => f.person?.toLowerCase() === subject)) return
  const totals = new Map<string, bigint>()
  for (const f of items) {
    const unit = f.currency || currency
    totals.set(unit, (totals.get(unit) ?? 0n) + (f.flow === 'refund' ? -1n : 1n) * BigInt(f.amount!))
  }
  const total = [...totals].map(([unit, amount]) => display(amount, unit)).join(' / ')
  const lines = items.map(f => '• ' + localDay(f.validFrom) + ' — ' + measureText(f, currency))
  return { answer: total ? [total, ...lines].join('\n') : 'I don’t have any matching payments to total.', ids: items.map(f => f.id) }
}
