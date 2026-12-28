import { itemWords } from './items.ts'
import { weeklyScope } from './dates.ts'

// Bind approval to one complete statement. An AI-provided line can be a whole paragraph.
const bullet = /^(?:[-*+•]\s+)/
const key = (s: string) => s.trim().replace(bullet, '').replace(/[.!?;]$/, '').replace(/\s+/g, ' ').toLowerCase()

export function statements(text: string) {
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
const clock = /\b(?:([01]?\d|2[0-3])(?::([0-5]\d)|h([0-5]\d)|(?<=\d\d)h|\s+Uhr)|(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])m)\b/gi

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

export function scheduled(text: string) {
  return hasSchedule(text) || weeklyScope(text).size > 0
}

// Find another rendering of a selected rule, e.g. 7am and 07:00.
// Compare the old values, never just the proposed replacement time.
export function sameRule(left: string, right: string, parent?: string) {
  if (key(left) === key(right)) return true
  const a = weeklyScope(left), b = weeklyScope(right)
  if (a.size !== b.size || [...a].some(day => !b.has(day))) return false
  const time = singleTime(left)
  if (time !== singleTime(right) || time === undefined && (!a.size || hasSchedule(left) || hasSchedule(right))) return false
  if (/\d/.test(left.replace(clock, '') + right.replace(clock, ''))) return false
  // Allow a verb and its activity name (train/training), never an
  // arbitrary prefix such as Anna/Annabelle.
  const subject = (line: string) => itemWords(line.replace(clock, '')).filter(w => w !== 'day' && !weeklyScope(w).size)
    .map(w => w.replace(/^(\p{L}{4,})ing$/u, '$1'))
  const subset = (words: string[], other: string[]) => words.length > 0 && words.every(w => other.includes(w))
  const x = subject(left), y = subject(right)
  // On a second page the only extra qualifier allowed is the source
  // page itself. "Calls" on Coaching is not a match for "Team calls".
  if (parent) return subset(x, [...y, ...subject(parent)]) && subset(y, x)
  return subset(x, y) && subset(y, x)
}

export function ruleOnPage(body: string, selected: string, parent?: string) {
  const matches = statements(body).filter(p => sameRule(p.source, selected, parent))
  if (matches.length === 1) return matches[0]!.source
}

// The provider selects the rule. A new day qualifies a general rule,
// but moving an existing weekly appointment can change its day too.
export function selectedTime(before: string, quote: string, next: string, effective?: string) {
  if (!scheduled(before) || !weeklyScope(before).size && weeklyScope(next + ' ' + quote).size) return false
  const evidence = times(quote)
  const otherNumbers = (line: string) => line.replace(clock, '').match(/\d+\p{L}*/gu)?.join(' ')
  const extra = otherNumbers(quote)
  const date = effective && !otherNumbers(next) && extra && extra.split(' ').every(n =>
    effective.split('-').some(v => Number(v) === Number(n)))
  return (!!date || otherNumbers(next) === extra) && times(next).every(t => evidence.some(e => e.minute === t.minute))
}

// If the model echoed a time correction, retain the wording of the
// selected weekly rule when its weekday and activity still match.
export function retimedRule(before: string, quote: string) {
  const minute = singleTime(quote)
  if (minute === undefined || singleTime(before) === undefined || !/#[.!]?$/.test(quote.replace(clock, '#'))) return
  const days = weeklyScope(quote), old = weeklyScope(before)
  if (days.size !== 1 || old.size !== 1 || !old.has([...days][0]!)) return
  // Leave added details (e.g. a new co-host or location) on the card.
  const words = itemWords(quote.replace(clock, '')).filter(w => w.length >= 4 && !weeklyScope(w).size)
  const activity = words.at(-1)
  if (!activity || !itemWords(before).some(w => w.length >= 5 && activity.startsWith(w))) return
  const time = [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':')
  const next = before.replace(clock, time)
  if (selectedTime(before, quote, next)) return next
}

export function correctedTime(message: string, next: string) {
  const [a, b, extra] = times(message)
  if (!a || !b || extra || a.minute === b.minute || /\d/.test(message.replace(clock, '') + next.replace(clock, ''))) return
  const forward = /\bfrom\s*$/i.test(a.before) && /\bto\s*$/i.test(b.before)
  const reverse = /\b(?:not|instead of)\s*$/i.test(b.before)
  if (forward && singleTime(next) === b.minute) return a.minute
  if (reverse && singleTime(next) === a.minute) return b.minute
}

// Prefer a unique matching subject to an unrelated pick, otherwise
// allow the provider to paraphrase the selected line.
export function changedTime(text: string, quote: string, next: string, selected: string, effective?: string) {
  const subject = (line: string) => {
    const name = key(line).replace(clock, '')
    return [...itemWords(name), ...name.match(/\d+/g) ?? []].sort().join(' ') || name
  }
  const target = subject(next)
  const matches = statements(text).filter(({ source }) => hasSchedule(source) && subject(source) === target)
  const chosen = selected && (matchStatement(text, [selected]) ?? ruleOnPage(text, selected))
  const before = matches.length === 1 ? matches[0]!.source : chosen
  if (!before || !selectedTime(before, quote, next, effective)) return
  if (!selected && times(quote).length > times(next).length && correctedTime(quote, next) !== singleTime(before)) return
  return before
}

// Require an exact match again at approval time. Never replace a partial word or a changed statement.
export function locate(text: string, before: string) {
  const matches = statements(text).filter(p => p.source === before || p.start === p.lineStart && p.line === before)
  return matches.length === 1 ? { ...matches[0]!, source: before } : undefined
}

export function rendered(before: string, after: string) {
  if (!after) return ''
  const prefix = bullet.test(after) ? '' : before.match(bullet)?.[0] ?? ''
  const suffix = /[.!?;]$/.test(after) ? '' : before.match(/[.!?;]$/)?.[0] ?? ''
  return prefix + after + suffix
}

export function substitute(text: string, before: string, after: string) {
  const part = locate(text, before)
  if (!part) throw new Error('Page changed or line is ambiguous. Review the page before editing.')
  const replacement = rendered(before, after)
  if (!replacement && part.line.trim() === before) {
    const tail = text.slice(part.lineStart + part.line.length).replace(/^\r?\n/, '')
    return text.slice(0, part.lineStart) + tail
  }
  return text.slice(0, part.start) + replacement + text.slice(part.start + before.length)
}
