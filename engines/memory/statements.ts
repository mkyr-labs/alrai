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

// Match a correction quoting both clock times against a single rule.
// Never select a line on the strength of the old time alone.
export function changedTime(text: string, message: string, next: string) {
  const clock = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g
  const times = message.match(clock)
  if (times?.length !== 2 || times[0] === times[1]) return
  const words = (s: string): string[] => key(s).replace(clock, '').match(/\p{L}+/gu) ?? []
  const matches = statements(text).filter(({ source }) => {
    const old = source.match(clock)
    if (old?.length !== 1 || !times.includes(old[0]!)) return false
    const fresh = times.find(t => t !== old[0])!
    if (!next.includes(fresh)) return false
    const subject = words(source)
    return subject.length && subject.every(w => words(message).includes(w) || words(next).includes(w))
  })
  return matches.length === 1 ? matches[0]!.source : undefined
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
