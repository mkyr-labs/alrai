import { localDay } from '@alrai/kit'
import { calendarDate, dateLabel } from './dates.ts'
import type { Fact } from './types.ts'

const units = /[£€$]|\b(?:gbp|pounds?|quid|eur|euros?|usd|dollars?)\b/gi
export function currencyOf(text: string) {
  const values = text.match(units)?.map(u => /^(?:£|gbp|pounds?|quid)$/i.test(u) ? '£'
    : /^(?:€|eur|euros?)$/i.test(u) ? '€' : '$')
  return values && new Set(values).size === 1 ? values[0]! : ''
}

export function currencyFor(facts: Fact[], message = '') {
  const preference = facts.find(f => f.key === 'currency')
  return currencyOf(message.split(/\bnot\b/i)[0]!) || currencyOf(preference?.text ?? '') ||
    currencyOf(facts.map(f => f.text).join(' '))
}

const number = /(?<![\d.\p{L}-])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?!\d|\.\d|,\d|\s*%|\p{L})/gu
export function amounts(text: string) {
  // Remove calendar dates and times first. Never turn 7 Jan, a percentage
  // or a lens measurement into a payment.
  return [...text.matchAll(number)].filter(m => {
    const before = text.slice(0, m.index)
    const after = text.slice(m.index + m[0].length)
    if (/[£€$]\s*$/.test(before)) return true
    return !/(?:\d{1,2}:|\bnet |\bon |(?:\d(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|[a-z] \d{1,2}),? $)/i.test(before)
      && !/^\s*(?:mm|cm|kg|days?|videos?|reels?|hours?|am|pm|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b|^:\d/i.test(after)
      && !/^\d{4}-\d\d-\d\d/.test(m.input.slice(m.index))
  })
}

function minor(value: string) {
  const [whole, fraction = ''] = value.replaceAll(',', '').split('.')
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'))
}

function display(value: bigint, currency: string) {
  const cents = value % 100n
  return currency + (value / 100n).toLocaleString('en-GB') + (cents ? '.' + String(cents).padStart(2, '0') : '')
}

// Only format an amount already present. No conversion or exchange rates.
export function withCurrency(text: string, currency: string) {
  const value = amounts(text)[0]
  if (!currency || currencyOf(text) || !value) return text
  return text.slice(0, value.index) + display(minor(value[0]), currency) + text.slice(value.index + value[0].length)
}

export function paymentDay(text: string, at: string) {
  const date = calendarDate(text, at)
  if (date && !date.monthOnly) return date.day
  return localDay(at, /\byesterday\b/i.test(text) ? -1 : 0)
}

export function direction(text: string) {
  if (/\b(?:not paid|unpaid|haven't|didn't|gifted|owe[ds]?|should|will|would|if|might|never|per (?:month|year)|every (?:month|week))\b/i.test(text)) return
  if (/\b(?:not|didn['’]?t|haven['’]?t|hasn['’]?t|could|expect|suppose|due|normally|usually)\b/i.test(text.split(', ')[0]!)) return
  if (/\b(?:(?:paid|sent) me|(?:got|been|was) paid|received|earned|income from)\b/i.test(text)) return 'income'
  if (/\b(?:bought|purchased|spent|paid)\b/i.test(text) && !/\bpaid (?:by|in|on|net)\b/i.test(text)) return 'spending'
}

export function category(text: string) {
  if (/\b(?:spend(?:ing)?|spent|expenses?|purchases?|buy|bought)\b/i.test(text)) return 'spending'
  if (/\b(?:income|earn(?:ed|ings)?|been paid|payments? received|brand money|received)\b/i.test(text)) return 'income'
}

function inPeriod(day: string, question: string, at: string) {
  const today = localDay(at)
  if (day > today) return false
  if (/\btoday\b/i.test(question)) return day === today
  if (/\byesterday\b/i.test(question)) return day === localDay(at, -1)
  if (/\bthis week\b/i.test(question)) return day >= localDay(at, -((new Date(at).getDay() + 6) % 7))
  const date = calendarDate(question, at)
  if (date) return day.startsWith(date.day.slice(0, date.monthOnly ? 7 : 10))
  if (/\b(?:this|last) month\b/i.test(question)) {
    const start = new Date(at)
    start.setDate(1)
    if (/last month/i.test(question)) start.setMonth(start.getMonth() - 1)
    return day.startsWith(localDay(+start).slice(0, 7))
  }
  if (/\b(?:this|last) year\b/i.test(question)) return Number(day.slice(0, 4)) === new Date(at).getFullYear() - Number(/last year/i.test(question))
  const year = question.match(/\b20\d\d\b/)?.[0]
  return !year || day.startsWith(year)
}

// An amount alone cannot identify a payment. Require the same payer,
// currency and any stated date before saying it is already on the Map.
export function paymentMatch(f: Fact, message: string, at: string) {
  const payer = f.text.match(/^(.+?) paid me\b/i)?.[1] ??
    f.text.match(/\b(?:by|from) ([\p{L}'-]+)/iu)?.[1]
  if (!payer || !message.toLowerCase().split(/[^\p{L}]+/u).includes(payer.toLowerCase().split(' ')[0]!)) return false
  if (currencyOf(message) && currencyOf(f.text) && currencyOf(message) !== currencyOf(f.text)) return false
  const date = calendarDate(message, at)
  const day = paymentDay(f.text, f.validFrom)
  if (date && !day.startsWith(date.day.slice(0, date.monthOnly ? 7 : 10))) return false
  const ordinal = message.match(/\bthe (\d{1,2})(?:th|st|nd|rd)\b/i)
  if (ordinal && day !== localDay(at).slice(0, 8) + ordinal[1]!.padStart(2, '0')) return false
  if (/\b(?:today|yesterday)\b/i.test(message) && paymentDay(message, at) !== day) return false
  const amount = amounts(f.text)[0]
  return amount && amounts(message).some(m => minor(m[0]) === minor(amount[0]))
}

export function calculation(question: string, at: string, facts: Fact[], currency: string,
  scoped: (f: Fact) => boolean, requested: string) {
  if (!/^(?:please )?(?:how much|total|what|list|show|give me)\b/i.test(question.trim())) return
  const words = question.toLowerCase().split(/[^\p{L}]+/u)
  const named = (f: Fact) => /\bper\b/i.test(f.text) && words.includes(f.text.split(' ')[0]!.toLowerCase())
  if (/\b(?:rate|pay|paying|charge)\b/i.test(question)) {
    const rates = facts.filter(f => scoped(f) && named(f))
    const rate = rates.length === 1 && rates[0]
    const value = rate && amounts(rate.text)[0]?.[0]
    if (rate && value) {
      const text = withCurrency(rate.text, currency)
      return { answer: dateLabel(requested + 'T12:00:00') + ' — ' + text, ids: [rate.id] }
    }
  }
  if (/\bset aside\b/i.test(question) && /how much/i.test(question)) {
    const rates = facts.filter(named)
    const rate = rates.length === 1 && rates[0]
    const tax = facts.find(f => f.key === 'tax-set-aside')
    const percent = tax?.text.match(/(\d+(?:\.\d{1,2})?)%/)?.[1]
    const value = rate && amounts(rate.text)[0]?.[0]
    if (value && tax && percent && rate) {
      const unit = currencyOf(rate.text) || currency
      const result = (minor(value) * minor(percent) + 5000n) / 10000n
      return { answer: display(result, unit) + ' (' + percent + '% of ' + display(minor(value), unit) + ').', ids: [rate.id, tax.id] }
    }
    return
  }
  const area = category(question)
  if (!area || /\b(?:taxable|should|could|would|budget|expect|forecast|when|why did|price|cost)\b/i.test(question)) return
  if (/\b(?:on|for|at|to)\s+(?!\d|(?:this|last|my|the) (?:week|month|year)\b)/i.test(question)) return
  const source = question.match(/\bfrom ([\p{L}'-]+)/iu)?.[1]?.toLowerCase()
  const items = []
  const totals = new Map<string, bigint>()
  const clients = facts.filter(f => /\bclients?\b/.test(f.about)).map(f => f.text.toLowerCase().split(' ')[0]!)
  for (const f of facts) {
    if (!f.about.split(/[:/]/).includes(area)) continue
    const tokens = f.text.toLowerCase().split(/[^\p{L}]+/u)
    if (source && !tokens.includes(source)) continue
    if (direction(f.text) !== area) continue
    if (/\b(?:bought|received|purchased|sent me)\b/i.test(f.text) &&
        !currencyOf(f.text) && !/\b(?:for|cost|income|spending|payment|money)\b/i.test(f.text)) continue
    const values = amounts(f.text)
    if (values.length !== 1) continue
    if (/\bbrand\b/i.test(question) && !tokens.includes('brand') && !clients.some(c => tokens.includes(c))) continue
    const day = paymentDay(f.text, f.validFrom)
    if (!inPeriod(day, question, at)) continue
    const unit = currencyOf(f.text) || currency
    totals.set(unit, (totals.get(unit) ?? 0n) + minor(values[0]![0]))
    items.push({ id: f.id, line: f.text.includes(day) ? f.text : day + ' — ' + f.text })
  }
  const total = [...totals].map(([unit, amount]) => display(amount, unit)).join(' + ')
  const answer = total ? 'Known ' + area + ' totals ' + total + '.\n' + items.map(i => '• ' + i.line).join('\n')
    : 'I don’t have any matching ' + area + ' payments to total.'
  return { answer, ids: items.map(i => i.id) }
}
