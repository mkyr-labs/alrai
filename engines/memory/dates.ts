import { localDay } from '@alrai/kit'
import type { Fact } from './types.ts'

const months = 'January February March April May June July August September October November December'.split(' ')
const names = months.map(m => m.slice(0, 3) + '(?:' + m.slice(3) + ')?').join('|')
const named = new RegExp('\\b(?:([0-3]?\\d)(?:st|nd|rd|th)?\\s+)?(' + names +
  ')(?:\\s+([0-3]?\\d)(?:st|nd|rd|th)?\\b)?(?:,?\\s+(20\\d{2}))?\\b', 'i')

export function calendarDate(text: string, at: string, future = false) {
  const iso = text.match(/\b\d{4}-\d\d-\d\d\b/)?.[0]
  if (iso && Number.isFinite(Date.parse(iso))) return { day: iso, monthOnly: false }
  const match = named.exec(text)
  if (!match) return
  const month = months.findIndex(m => m.toLowerCase().startsWith(match[2]!.toLowerCase()))
  const date = match[1] ?? match[3]
  if (month < 0 || (!date && /^may$/i.test(match[2]!) && /\bmay (?:i|we|you|have)\b/i.test(text))) return
  const now = new Date(at)
  let year = Number(match[4] ?? now.getFullYear())
  if (!match[4]) {
    if (future && month < now.getMonth()) year++
    if (!future && month > now.getMonth() && (date || /\b(?:last|paid|spent|did|was)\b/i.test(text))) year--
  }
  const start = new Date(year, month, Number(date ?? 1))
  if (start.getMonth() === month) return { day: localDay(+start), monthOnly: !date }
}

export function startsOn(text: string, at: string) {
  for (const match of text.matchAll(/\b(?:from|starting|effective|as of) (?:the |in )?/gi)) {
    const from = text.slice(match.index + match[0].length)
    const date = calendarDate(from, at, true)
    if (date && (from.match(named)?.index === 0 || from.startsWith(date.day))) {
      return new Date(date.day + 'T00:00:00').toISOString()
    }
  }
}

export function dateLabel(at: string, includeDay = false) {
  return new Date(at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', day: includeDay ? 'numeric' : undefined })
}

// Keep the approved line readable as one statement. The two facts retain
// their individual texts and meet at the same local midnight.
export function datedLine(before: string, after: string, effective: string) {
  const precise = new Date(effective).getDate() !== 1
  const until = dateLabel(localDay(effective, -1) + 'T12:00:00', precise)
  return before.replace(/[.!?]$/, '') + ' through ' + until + ', then ' +
    after.replace(/[.!?]$/, '') + ' from ' + dateLabel(effective, precise) + '.'
}

// A question's date selects a scheduled value only. A question about last
// month's purchases should not roll back unrelated corrections.
export function selectVersions(versions: Fact[], at: string, question: string, day?: string) {
  const date = calendarDate(question, at)
  const requested = day ?? date?.day ?? localDay(at)
  const scheduled = new Set(versions.filter(f => f.validFrom > f.created).map(f => f.about + '\n' + f.key))
  const scoped = (f: Fact) => scheduled.has(f.about + '\n' + f.key)
  const facts = versions.filter(f => {
    if (!scoped(f) || (!date && !day)) return f.validFrom <= at && (!f.validUntil || f.validUntil > at)
    const start = localDay(f.validFrom)
    return (start <= requested || date?.monthOnly && start.slice(0, 7) === requested.slice(0, 7) && f.created === f.validFrom) &&
      (!f.validUntil || localDay(f.validUntil) > requested)
  })
  return { facts, scoped, requested }
}
