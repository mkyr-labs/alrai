import { itemWords } from './items.ts'
import { weeklyScope } from './dates.ts'

// Bind approval to one complete statement. An AI-provided line can be a whole paragraph.
const bullet = /^(?:[-*+•]\s+)/
const key = (s: string) => s.trim().replace(bullet, '').replace(/[.!?;]$/, '').replace(/\s+/g, ' ').toLowerCase()

function statements(text: string) {
  const result = []
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line = match[0]
    let offset = match.index
    for (const part of line.split(/(?<=[.!?;])(?=[ \t])/)) {
      const source = part.trim()
      if (source) result.push({ source, start: offset + part.indexOf(source), line, lineStart: match.index })
      offset += part.length
    }
  }
  return result
}

export function matchStatement(text: string, candidates: unknown[]) {
  const parts = statements(text)
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !key(candidate)) continue
    const matches = parts.filter(p => key(p.source) === key(candidate))
    if (matches.length === 1) return matches[0]!.source
  }
}

// After Forget there is no fact ID to match. For a missed date correction,
// require a unique complete note with only its day of the month changed.
export function changedDay(text: string, next: string) {
  const day = /\b(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)\b/g
  function pattern(line: string) {
    const note = key(line)
    if (note.match(day)?.length === 1 && /\p{L}/u.test(note.replace(day, ''))) return note.replace(day, '#')
  }
  const target = pattern(next)
  if (!target) return
  const matches = statements(text).filter(part => pattern(part.source) === target)
  if (matches.length === 1) return matches[0]!.source
}

// Compare wall times independently of spelling. Keep the member's
// original spelling for the proposed line.
const clock = /\b(?:([01]?\d|2[0-3])(?::([0-5]\d)|h([0-5]\d)|(?<=\d\d)h)|(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])m)\b/gi

function times(text: string) {
  return [...text.matchAll(clock)].map(m => ({
    minute: 60 * (m[1] ? Number(m[1]) : Number(m[4]) % 12 + (m[6]?.toLowerCase() === 'p' ? 12 : 0)) +
      Number(m[2] || m[3] || m[5] || 0),
    before: text.slice(0, m.index)
  }))
}

export function singleTime(text: string) {
  const values = times(text)
  return values.length === 1 ? values[0]!.minute : undefined
}

const hours = /\b\d+h\b/i
export function hasSchedule(text: string) {
  return times(text).length > 0 || hours.test(text)
}

// Validate the selected rule, independently of how the change was phrased.
// A pair of new times must not replace a single time (or vice versa).
export function selectedTime(before: string, quote: string, next: string) {
  const old = times(before)
  const after = times(next)
  const evidence = times(quote)
  const days = weeklyScope(before)
  if ([...weeklyScope(next + ' ' + quote)].some(day => !days.has(day))) return false
  // An existing clock rule gives context to a bare hour. Keep the
  // spelling supplied by the member and don't guess AM or PM.
  if (old.length === 1 && !after.length && !evidence.length) {
    const hour = next.match(/\b(?:[01]?\d|2[0-3])\b/g)
    return hour?.length === 1 && quote.match(/\d+/g)?.join(' ') === hour[0]
  }
  // A duration changes a quantity, not a time of day.
  if (!old.length && !after.length && hours.test(before) && hours.test(next)) {
    return key(before).replace(hours, '#') === key(next).replace(hours, '#') &&
      quote.match(hours)?.[0] === next.match(hours)?.[0]
  }
  if (!old.length || old.length !== after.length || !after.every(t => evidence.some(e => e.minute === t.minute))) return false
  if (evidence.length === after.length) return true
  // When both values are quoted, an extra clause with its own subject
  // (e.g. a second day) must stay separate.
  return after.length === 1 && evidence.length === 2 && evidence.some(t => t.minute === old[0]!.minute) &&
    itemWords(next.replace(clock, '')).every(w => itemWords(before.replace(clock, '')).includes(w))
}

export function correctedTime(message: string, next: string) {
  const [a, b, extra] = times(message)
  if (!a || !b || extra || a.minute === b.minute || /\d/.test(message.replace(clock, '') + next.replace(clock, ''))) return
  const forward = /\bfrom\s*$/i.test(a.before) && /\bto\s*$/i.test(b.before)
  const reverse = /\b(?:not|instead of)\s*$/i.test(b.before)
  if (forward && singleTime(next) === b.minute) return a.minute
  if (reverse && singleTime(next) === a.minute) return b.minute
}

// A selected line can be paraphrased in any language. Only a unique
// exact match with the clock removed is stronger than the provider's pick.
export function changedTime(text: string, quote: string, next: string, selected: string) {
  const subject = (line: string) => key(line).replace(clock, '#').replace(/\s+/g, ' ').trim()
  const target = subject(next)
  const matches = statements(text).filter(({ source }) => subject(source) === target)
  const chosen = matchStatement(text, [selected])
  const before = matches.length === 1 ? matches[0]!.source : chosen
  if (!before || !selectedTime(before, quote, next)) return
  if (!selected && times(quote).length > times(next).length && correctedTime(quote, next) !== singleTime(before)) return
  return before
}

// Require an exact match again at approval time. Never replace a partial word or a changed statement.
export function locate(text: string, before: string) {
  const matches = statements(text).filter(p => p.source === before)
  return matches.length === 1 ? matches[0] : undefined
}

export function substitute(text: string, before: string, after: string) {
  const part = locate(text, before)
  if (!part) throw new Error('Page changed or line is ambiguous. Review the page before editing.')
  let replacement = after
  if (replacement) {
    if (!bullet.test(replacement)) replacement = (before.match(bullet)?.[0] ?? '') + replacement
    if (!/[.!?;]$/.test(replacement)) replacement += before.match(/[.!?;]$/)?.[0] ?? ''
  } else if (part.line.trim() === before) {
    const tail = text.slice(part.lineStart + part.line.length).replace(/^\r?\n/, '')
    return text.slice(0, part.lineStart) + tail
  }
  return text.slice(0, part.start) + replacement + text.slice(part.start + before.length)
}
