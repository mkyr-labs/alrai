import { localDay } from '@alrai/kit'
import type { Fact, Query } from './types.ts'

const locales = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl']
const names = new Map<string, number>()
for (const locale of locales) {
  for (const month of ['short', 'long'] as const) {
    const format = new Intl.DateTimeFormat(locale, { month })
    for (let i = 0; i < 12; i++) names.set(format.format(new Date(2024, i, 1)).toLowerCase().replace(/\.$/, ''), i + 1)
  }
}

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}]+|\d+/gu) ?? []
}

// A named month without a day is still usable if the model omitted the
// bounds. Never extend a model's explicit date range to additional months.
export function requestedPeriod(query: Query, text: string, at: string) {
  const parts = tokens(text)
  const months = parts.map(w => names.get(w)).filter(m => m !== undefined)
  if (months.length === 1 && ((!query.from && !query.until) ||
      (query.from && !supportedDay(query.from, text, at, true)))) {
    const year = parts.find(w => /^(?:19|20)\d\d$/.test(w)) ?? localDay(at).slice(0, 4)
    query.from = year + '-' + String(months[0]).padStart(2, '0') + '-01'
    query.until = localDay(new Date(Number(year), months[0]!, 0, 12).toISOString())
  }
  return (!query.from || supportedDay(query.from, text, at, true)) &&
    (!query.until || supportedDay(query.until, text, at, true)) &&
    (!query.from || !query.until || query.from <= query.until)
}

export function mentionsToday(text: string) {
  const parts = tokens(text)
  return locales.some(locale =>
    parts.includes(new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'day').toLowerCase()))
}

export function validDay(day: string) {
  return /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
}

// Check a resolved calendar value against its source. Relative words are
// calendar data only. They never decide which action to take.
export function supportedDay(day: string, text: string, at: string, boundary = false) {
  if (!validDay(day)) return false
  if (text.includes(day) || day === localDay(at)) return true
  const date = new Date(day + 'T12:00:00')
  const today = new Date(at)
  const parts = tokens(text)
  const years = parts.filter(w => /^(?:19|20)\d\d$/.test(w))
  const year = date.getFullYear()
  if (years.length ? !years.includes(String(year)) : Math.abs(year - today.getFullYear()) > 1) return false
  const month = date.getMonth() + 1
  const number = date.getDate()
  const monthEnd = new Date(year, month, 0).getDate()
  if (parts.some(w => names.get(w) === month)) {
    if (number === 1 || (boundary && number === monthEnd)) return true
    if (parts.some(w => Number(w) === number)) return true
  }
  if (boundary && years.includes(String(year)) && ((number === 1 && month === 1) || (number === 31 && month === 12))) return true
  for (const locale of locales) {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
    const contains = (offset: number, unit: Intl.RelativeTimeFormatUnit) =>
      text.toLowerCase().includes(relative.format(offset, unit).toLowerCase())
    for (const offset of [-1, 0, 1]) {
      if (day === localDay(at, offset) && contains(offset, 'day')) return true
      if (!boundary) continue
      if (contains(offset, 'month') && (year - today.getFullYear()) * 12 + month - today.getMonth() - 1 === offset &&
          (number === 1 || number === monthEnd)) return true
      if (contains(offset, 'year') && year === today.getFullYear() + offset &&
          ((number === 1 && month === 1) || (number === 31 && month === 12))) return true
      const monday = -((today.getDay() + 6) % 7) + offset * 7
      if (contains(offset, 'week') && (day === localDay(at, monday) || day === localDay(at, monday + 6))) return true
    }
  }
  return false
}

export function midnight(day: string) {
  return new Date(day + 'T00:00:00').toISOString()
}

export function datedLine(before: string, after: string, effective: string) {
  const format = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString('en-GB',
    { month: 'long', year: 'numeric', day: new Date(effective).getDate() === 1 ? undefined : 'numeric' })
  return before.replace(/[.!?]$/, '') + ' through ' + format(localDay(effective, -1)) + ', then ' +
    after.replace(/[.!?]$/, '') + ' from ' + format(localDay(effective)) + '.'
}

export function selectVersions(versions: Fact[], at: string, day?: string) {
  // Keep unrelated facts available when a date was requested for one property.
  const scheduled = new Set(versions.filter(f => f.validFrom > f.created).map(f => f.about + '\n' + f.key))
  return versions.filter(f => {
    if (!day || !scheduled.has(f.about + '\n' + f.key)) return f.validFrom <= at && (!f.validUntil || f.validUntil > at)
    const start = localDay(f.validFrom)
    return (start <= day || start.slice(0, 7) === day.slice(0, 7) && f.created === f.validFrom) &&
      (!f.validUntil || localDay(f.validUntil) > day)
  })
}
