import { clockStyle, localDay } from '@alrai/kit/day'
import type { Fact } from './types.ts'

export const locales = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl']
const calendarWords = (text: string) => text.toLowerCase().match(/[\p{L}\d]+/gu)?.join(' ') ?? ''
const relative = new Map<string, { unit: Intl.RelativeTimeFormatUnit, delta: number }>()
const present = new Set<string>()
const dayLabels = new Set<string>()
const shortMonths = new Map<string, number>()
const months = new Map<string, number>(), weekdays = new Map<string, number>()
// Share the locale's small counts with the receipt quantity check.
const counts = {
  en: 'one two three four five six seven eight nine ten eleven twelve',
  de: 'einem zwei drei vier fünf sechs sieben acht neun zehn elf zwölf',
  fr: 'un deux trois quatre cinq six sept huit neuf dix onze douze',
  es: 'un dos tres cuatro cinco seis siete ocho nueve diez once doce',
  it: 'un due tre quattro cinque sei sette otto nove dieci undici dodici',
  pt: 'um dois três quatro cinco seis sete oito nove dez onze doze',
  nl: 'een twee drie vier vijf zes zeven acht negen tien elf twaalf'
}
export function spelledCount(text: string, count: number, language?: string) {
  if (count < 2 || count > 12) return false
  const tokens = calendarWords(text).split(' ')
  return Object.entries(counts).some(([locale, words]) =>
    (!language || language === locale) && tokens.includes(words.split(' ')[count - 1]!))
}
for (const locale of locales) {
  const words = counts[locale as keyof typeof counts]
  const numeric = new Intl.RelativeTimeFormat(locale)
  for (const [i, word] of words.split(' ').entries()) {
    const phrase = numeric.format(-i - 1, 'day')
    for (const label of [phrase, phrase.replace(/\d+/, word)]) {
      relative.set(calendarWords(label), { unit: 'day', delta: -i - 1 })
      dayLabels.add(label)
    }
  }
  const format = new Intl.DateTimeFormat(locale, { month: 'long' })
  for (let i = 0; i < 12; i++) months.set(format.format(new Date(2024, i, 1)).toLowerCase(), i)
  if (locale === 'en' || locale === 'de') {
    const short = new Intl.DateTimeFormat(locale, { month: 'short' })
    for (let i = 0; i < 12; i++) shortMonths.set(short.format(new Date(2024, i, 1)).toLowerCase().replace('.', ''), i)
  }
  const day = new Intl.DateTimeFormat(locale, { weekday: 'long' })
  for (let i = 0; i < 7; i++) weekdays.set(day.format(new Date(2024, 0, 7 + i)).toLowerCase(), i)
  const formatRelative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  for (const unit of ['second', 'day'] as const) present.add(calendarWords(formatRelative.format(0, unit)))
  for (const unit of ['day', 'week', 'quarter', 'month', 'year'] as const) {
    for (const delta of unit === 'day' ? [0, -1, 1, -2] : [0, -1, 1]) {
      const label = formatRelative.format(delta, unit)
      relative.set(calendarWords(label), { unit, delta })
      if (unit === 'day' && delta <= 0) dayLabels.add(label)
    }
  }
}

// Intl supplies one spelling per locale. Also accept these common
// alternatives and resolve compound relative dates before their suffix.
for (const label of ["l'altro ieri", 'antes de ayer', 'antes de ontem', 'the day before yesterday']) {
  relative.set(calendarWords(label), { unit: 'day', delta: -2 })
  dayLabels.add(label)
}
for (const label of ['this morning', 'this afternoon', 'this evening', 'heute Morgen', 'ce matin',
  'esta mañana', 'stamattina', 'esta manhã', 'vanochtend']) {
  relative.set(calendarWords(label), { unit: 'day', delta: 0 })
  dayLabels.add(label)
}
const relativePhrases = [...relative].sort(([a], [b]) => b.length - a.length)

// Keep the receipt anchored to its own local day, including in an answer
// weeks later. Longer labels such as "avant-hier" must match first.
const relativeDays = new RegExp('(?<![\\p{L}-])(?:' +
  [...dayLabels].sort((a, b) => b.length - a.length).map(s => s.replace(/['’]/g, "['’]")).join('|') +
  ')(?![\\p{L}-])', 'giu')

export function receiptDescription(text: string, day: string, at: string) {
  return text.replace(/^(?:\d{4}-\d\d-\d\d\s*[:—-]\s*)+/, '')
    .replace(relativeDays, word => word.toLowerCase() === 'hier' && day !== localDay(at, -1) ? word : '')
    .replace(/\s+([.,;!?])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,;:—-]+|[\s,;:—-]+$/g, '')
}

export function addedDay(text: string, quote: string) {
  return !!relativeDate(text, true) && !relativeDate(quote, true)
}

function relativeDate(text: string, dayOnly = false) {
  const phrase = calendarWords(text)
  const padded = ' ' + phrase + ' '
  for (const [label, date] of relativePhrases) {
    if (dayOnly && date.unit !== 'day') continue
    // French yesterday is also German "here". Require an explicit date phrase.
    if (phrase === label || label !== 'hier' && padded.includes(' ' + label + ' ')) return date
  }
}

export function validDay(day: string) {
  return /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
}

interface Period { from: string, until: string }
function one(day: string): Period {
  return validDay(day) ? { from: day, until: day } : { from: '', until: '' }
}
function calendar(year: number, month: number, day: number) {
  return localDay(new Date(year, month, day, 12).toISOString())
}
function exact(year: number, month: number, day: number) {
  const value = calendar(year, month, day)
  return Number(value.slice(8)) === day && Number(value.slice(5, 7)) === month + 1 ? one(value) : one('')
}

// Ranges are inclusive local calendar days. An empty bound means the
// requested dates are unclear. No period at all is a different case.
const season = /\b(?:spring|summer|autumn|fall|winter|frühling|frühjahr|sommer|herbst)\b/iu

// A recurring exception adds a new rule. Match the same weekday names
// as the calendar, including recurring forms such as Mondays and montags.
export function weeklyScope(text: string) {
  const days = new Set<number>()
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    const day = weekdays.get(word) ?? weekdays.get(word.replace(/s$/, ''))
    if (day !== undefined) days.add(day)
  }
  if (/\b(?:week-?ends?|wochenende[ns]?|fin de semana|fine settimana|fim de semana)\b/iu.test(text)) {
    days.add(0)
    days.add(6)
  }
  return days
}

// Keep explicit seasonal ranges ambiguous, but don't treat a seasonal
// name as a date constraint. Weekdays can also be part of an item name.
export function lookupText(text: string, descriptions: string[], subject = '') {
  return text.replace(/\p{L}+/gu, (word, i) => {
    const before = text.slice(0, i)
    const after = text.slice(i + word.length)
    // A named billing period can differ from the date money arrived.
    // Require the same item and period together in the saved description.
    if (months.has(word.toLowerCase())) {
      const billing = before.match(/\p{L}+\s+(?:for|für|pour)\s+$/iu)?.[0]
      if (billing && descriptions.some(line => line.toLowerCase().includes((billing + word).toLowerCase()))) return ''
      const name: string[] = subject.toLowerCase().match(/\p{L}+/gu) ?? []
      if (name.length > 1 && name.includes(word.toLowerCase()) &&
          descriptions.some(line => name.every(w => line.toLowerCase().includes(w)))) return ''
    }
    if (season.test(word)) return !/^\s+\p{L}/u.test(after) ||
      /\b(?:in|last|this|im|letzten|diesem|over|during|since|from|between|until)(?: the)?\s+$/i.test(before) ? word : ''
    if (!weekdays.has(word.toLowerCase())) return word
    const phrase = text.slice(i).match(/^\p{L}+\s+\p{L}+/u)?.[0].toLowerCase()
    return phrase && descriptions.some(line => line.toLowerCase().includes(phrase)) ? '' : word
  })
}

export function asksForPresent(text: string) {
  const phrase = ' ' + calendarWords(text) + ' '
  return [...present].some(word => phrase.includes(' ' + word + ' '))
}

export function period(text: string, at: string, payment = false): Period | undefined {
  const range = interval(text, at, payment)
  if (range?.from && /\b(?:so far|to date|bisher)\b/i.test(text) && range.until > localDay(at)) {
    return range.from <= localDay(at) ? { from: range.from, until: localDay(at) } : one('')
  }
  return range
}

function interval(text: string, at: string, payment: boolean): Period | undefined {
  // Don't accept the embedded month or year as the whole period.
  if (season.test(text)) return one('')
  // "Up to March" is an open range. "Added up to in Q1" and a
  // price going up to a number are not date boundaries.
  const limit = text.match(/\b(?:up to|bis zu[mr]?)\s+(?!in\b)(.+)/iu)?.[1]
  if (limit && !/^[£€$]/.test(limit)) {
    const unit = limit.match(/^\d+(?:[.,]\d+)?\s*([£€$]|[a-z]{3}\b)/i)?.[1]
    if (!unit || unit.length > 1 && !Intl.supportedValuesOf('currency').includes(unit.toUpperCase())) return one('')
  }
  const since = text.match(/\b(?:since|seit)\s+(.+)/i)
  if (since) {
    const start = single(since[1]!, at, payment)?.from
    return start && start <= localDay(at) ? { from: start, until: localDay(at) } : one('')
  }
  const rolling = text.match(/\b(?:last|past|previous|letzten)\s+(\d+)\s+(days?|weeks?|months?|tage[n]?|wochen?|monate[n]?)\b/i)
  if (rolling) {
    const n = Number(rolling[1])
    const unit = rolling[2]![0]!.toLowerCase()
    if (!n || n > 1200) return one('')
    const date = new Date(at)
    const from = unit === 'm' ? calendar(date.getFullYear(), date.getMonth() - n + 1, 1)
      : localDay(at, 1 - n * (unit === 'w' ? 7 : 1))
    return { from, until: localDay(at) }
  }
  const result = single(text, at, payment)
  if (!result) {
    return /\b(?:last|past|previous|next|before|after|between|until|ago|vor|letzte[nrs]?)\b/i.test(text) ? one('') : undefined
  }
  for (const sep of text.matchAll(/\s+(to|through|until|and|bis|und|al|[-–—])\s+/gi)) {
    const left = single(text.slice(0, sep.index), at, payment)
    if (!left) continue
    const right = single(text.slice(sep.index + sep[0].length), at, payment)
    const pair = /^(and|und)$/i.test(sep[1]!)
    const between = /\b(between|zwischen)\b/i.test(text)
    if (!right && pair && !between) continue
    if (!left.from || !right?.until || right.until < left.from) return one('')
    // Separate, non-adjacent months must not include the gap.
    if (pair && !between && localDay(left.until + 'T12:00:00', 1) !== right.from) return one('')
    return { from: left.from, until: right.until }
  }
  if (/\b(?:between|until|half of|week of|quarter of|zwischen)\b/i.test(text)) return one('')
  const bound = text.replace(/\bthe day before yesterday\b/i, '').match(/\b(?:before|after)\s+(.+)/i)
  if (bound && single(bound[1]!, at, payment)) return one('')
  return result
}

function single(text: string, at: string, payment: boolean): Period | undefined {
  const today = new Date(at)
  const y = today.getFullYear(), m = today.getMonth()
  const iso = text.match(/\b\d{4}-\d\d-\d\d\b/)
  if (iso) return one(iso[0])
  const numeric = text.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/)
  if (numeric) {
    const order = new Intl.DateTimeFormat(clockStyle().locale, { month: 'numeric', day: 'numeric' })
      .formatToParts(today).find(p => p.type === 'day' || p.type === 'month')?.type
    const monthFirst = order === 'month'
    return exact(Number(numeric[3]), Number(numeric[monthFirst ? 1 : 2]) - 1, Number(numeric[monthFirst ? 2 : 1]))
  }
  const lower = text.toLowerCase()
  const ago = lower.match(/\b(\d+)\s+(days?|weeks?)\s+ago\b|\bvor\s+(\d+)\s+(tag(?:e|en)?|wochen?)\b/)
  if (ago) {
    const days = Number(ago[1] ?? ago[3]) * ((ago[2] ?? ago[4])!.startsWith('w') ? 7 : 1)
    return days <= 36500 ? one(localDay(at, -days)) : one('')
  }
  const words = lower.match(/[\p{L}]+|\d+/gu) ?? []
  const year = text.match(/(?<![£€$\d])\b(?:19|20)\d{2}\b(?!\s*(?:[£€$]|[A-Z]{3}\b))/)?.[0]
  const quarter = lower.match(/\b(?:q(\d+)|(\d+)\.\s*quartal)\b/)
  if (quarter) {
    const n = Number(quarter[1] ?? quarter[2])
    if (n < 1 || n > 4) return one('')
    const target = year ? Number(year) : y
    return { from: calendar(target, 3 * (n - 1), 1), until: calendar(target, 3 * n, 0) }
  }
  let wholeMonth: Period | undefined
  for (const match of text.matchAll(/\p{L}+/gu)) {
    const name = match[0]
    const long = months.get(name.toLowerCase())
    if (long === undefined && !shortMonths.has(name.toLowerCase())) continue
    const before = text.slice(0, match.index).match(/(?:^|[^\d£$€.,])(\d{1,2})(?:st|nd|rd|th|\.)?\s+(?:(?:of|de)\s+)?$/i)
    const after = text.slice(match.index + name.length).match(/^\s+(\d{1,2})(?:st|nd|rd|th)?\b/i)
    const day = Number(before?.[1] ?? after?.[1])
    // Only a complete day and month can use an abbreviation.
    const month = long ?? (day ? shortMonths.get(name.toLowerCase()) : undefined)
    if (month === undefined) continue
    if (name.toLowerCase() === 'may' && !day && !year && !/^May[.?!\s]*$|\b(?:in|from|for|during|until|since|of)\s+May\b/.test(text)) continue
    // A yearless price change can cross New Year. Payment lookups
    // still use the most recent occurrence of the named month.
    const forward = !payment && month < m && /\b(?:from|a partir de)\s*$/i.test(text.slice(0, match.index))
    const target = year ? Number(year) : forward ? y + 1 : y - Number(payment && month > m)
    if (day) return exact(target, month, day)
    wholeMonth ??= { from: calendar(target, month, 1), until: calendar(target, month + 1, 0) }
  }
  if (wholeMonth) return wholeMonth
  const weekday = words.map(w => weekdays.get(w)).find(d => d !== undefined)
  const namedDay = payment && weekday !== undefined && lower.match(/(\p{L}+)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/u)
  const ordinal = namedDay && weekdays.get(namedDay[1]!) === weekday ? namedDay[2] :
    lower.match(/\b(?:on|from)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/)?.[1] ??
    lower.match(/^(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s*[.?!,]?\s*$/)?.[1]
  if (ordinal) {
    const day = Number(ordinal)
    const target = new Date(y, m - Number(payment && day > today.getDate()), 1)
    if (payment && weekday !== undefined && new Date(target.getFullYear(), target.getMonth(), day).getDay() !== weekday) return one('')
    return exact(target.getFullYear(), target.getMonth(), day)
  }
  if (payment && weekday !== undefined) {
    let offset = (today.getDay() - weekday + 7) % 7
    if (/\b(next|nächsten)\b/i.test(text)) offset -= 7
    else if (offset === 0 && /\b(last|letzten)\b/i.test(text)) offset = 7
    return one(localDay(at, -offset))
  }
  const range = relativeDate(text)
  if (range) {
    const { unit, delta } = range
    if (unit === 'day') return one(localDay(at, delta))
    if (unit === 'week') {
      const monday = delta * 7 - (today.getDay() + 6) % 7
      return { from: localDay(at, monday), until: localDay(at, monday + 6) }
    }
    if (unit === 'quarter') {
      const first = 3 * (Math.floor(m / 3) + delta)
      return { from: calendar(y, first, 1), until: calendar(y, first + 3, 0) }
    }
    if (unit === 'month') return { from: calendar(y, m + delta, 1), until: calendar(y, m + delta + 1, 0) }
    if (unit === 'year') return { from: calendar(y + delta, 0, 1), until: calendar(y + delta, 11, 31) }
  }
  if (year) return { from: year + '-01-01', until: year + '-12-31' }
}

// Trust the member's date words, never the provider's inferred ISO field.
// A date supplied only in normalized form must be recoverable from the
// payment quote. Don't borrow another sentence's weekday.
export function paymentDay(when: string, quote: string, at: string, fallback: string, inferred = '', language = '') {
  // With no quoted date field, require both the ambiguous word and
  // independent confirmation of the French reading from extraction.
  if ((language === 'fr' || !language && inferred === localDay(at, -1)) &&
      calendarWords(when || quote).split(' ').includes('hier') && !period(when || quote, at, true)) when = 'hier'
  const phrase = when || quote
  const range = period(phrase, at, true)
  // A receipt can also name the period or work it pays for. An
  // explicit relative day in that clause anchors the transfer.
  if (!when || !range || range.from !== range.until) {
    const words: string[] = quote.toLowerCase().match(/\p{L}+/gu) ?? []
    const relative = relativeDate(quote, true)
    if (relative && relative.delta <= 0) {
      const date = localDay(at, relative.delta)
      if (words.some(w => weekdays.has(w) && weekdays.get(w) !== new Date(date + 'T12:00:00').getDay())) return ''
      return date
    }
  }
  // A transfer reported as happening now can mention a different
  // billing month. A specific transfer day, if given, takes priority.
  const month = range && range.from.endsWith('-01') && range.from.slice(0, 7) === range.until.slice(0, 7)
  if (month && range.from === localDay(at)) return range.from
  if ((!range || month) && /\b(?:just|now|gerade|soeben)\b/i.test(quote)) return localDay(at)
  if (!range) return when ? '' : fallback
  if (!range.from || range.from !== range.until || range.from > localDay(at)) return ''
  const day = new Date(range.from + 'T12:00:00').getDay()
  for (const word of phrase.toLowerCase().match(/\p{L}+/gu) ?? []) {
    if (weekdays.has(word) && weekdays.get(word) !== day) return ''
  }
  return range.from
}

// A reply made up solely of calendar words can resolve a pending day.
// Never treat it as a new independent detail about the member.
export function dayReply(text: string, at: string) {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? []
  if (relative.get(calendarWords(text))?.unit !== 'day' && !words.every(w => relative.get(w)?.unit === 'day' ||
    weekdays.has(w) || months.has(w) || shortMonths.has(w) ||
    /^(?:on|the|of|st|nd|rd|th|am|der)$/.test(w))) return
  const day = paymentDay('', text, at, '')
  if (!day) return
  const ordinal = text.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/i)
  if (!ordinal || Number(ordinal[1]) === Number(day.slice(8))) return day
}

export function supportedDay(day: string, text: string, at: string) {
  if (!validDay(day)) return false
  const range = period(text, at)
  return range ? day === range.from || day === range.until || text.includes(day) : day === localDay(at)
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
  const replaced = new Set(versions.filter(f => f.replacedBy || f.validFrom > f.created).map(f => f.about + '\n' + f.key))
  return versions.filter(f => {
    // A transfer is a single event. A correction invalidates the old
    // receipt even when the question asks about the original month.
    if (f.kind === 'payment' || f.kind === 'undated') return !f.validUntil && f.validFrom <= at
    if (!day || !replaced.has(f.about + '\n' + f.key)) return f.validFrom <= at && (!f.validUntil || f.validUntil > at)
    return localDay(f.validFrom) <= day && (!f.validUntil || localDay(f.validUntil) > day)
  })
}
