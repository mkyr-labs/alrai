import { clock, date, minute, monday, shift, type Entry } from '../calendar.ts'
import { planIntent } from '../intent.ts'
import type { Store } from './store.ts'

export type Question = { message: string, preferences: string[], session: string, turn: string }

function dayFor(text: string, today: string) {
  const iso = text.match(/\b\d{4}-\d\d-\d\d\b/)?.[0]
  if (iso) return iso
  if (/\btomorrow\b/i.test(text)) return shift(today, 1)
  if (/\btoday\b/i.test(text)) return today
  const day = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday']
    .findIndex(name => text.toLowerCase().includes(name))
  return day < 0 ? undefined : shift(today, (day - date(today).getDay() + 7) % 7 || 7)
}

function timeIn(text: string) {
  const m = text.match(/\b(?:(?:at|after|from|before|to)\s+(\d{1,2})(?::(\d\d))?\s*([ap]m)?|(\d{1,2})(?::(\d\d)\s*([ap]m)?|\s*([ap]m)))\b/i)
  if (!m) return
  const hour = Number(m[1] ?? m[4])
  const minutes = Number(m[2] ?? m[5] ?? 0)
  const suffix = (m[3] ?? m[6] ?? m[7])?.toLowerCase()
  if (hour > 23 || minutes > 59 || (suffix && (hour > 12 || !hour))) throw new Error('Choose a valid time.')
  return (suffix ? hour % 12 + (suffix === 'pm' ? 12 : 0) : hour) * 60 + minutes
}

function free(entries: Entry[], time: number, duration: number) {
  return !entries.some(e => e.kind === 'event' && minute(e.time) < time + duration && minute(e.time) + e.minutes > time)
}

const label = (day: string) => date(day).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })

export function ask(store: Store, question: Question, today: string) {
  const { message, preferences, session, turn } = question
  const text = message.trim().replace(/[.?!]+$/, '')
  const intent = planIntent(message)
  const target = intent === 'move' ? text.split(/\s+(?:to|until|for)\s+/i).at(-1)! : text
  const requested = dayFor(target, today)
  let day = requested ?? today
  if (intent === 'list') {
    const week = /\bweek\b/i.test(text)
    const start = week ? shift(monday(day), /\bnext week\b/i.test(text) ? 7 : 0) : day
    const entries = store.list(start, week ? shift(start, 6) : start).filter(e =>
      !e.done && (!/to-?dos/i.test(text) || e.kind === 'todo'))
    const when = week ? 'Week of ' + label(start) : label(day)
    return entries.length ? when + '\n\n' + entries.map(e => '- ' + [
      week && label(e.day), e.time, e.kind === 'todo' && 'To-do', e.title, e.detail,
    ].filter(Boolean).join(' · ')).join('\n') : 'Nothing planned for ' + when + '.'
  }
  if (intent === 'add') {
    const title = text.replace(/^.*?\b(?:remind me to|add|schedule|book)\s+(?:an? )?(?:(?:event|to-?do|reminder)[: ]+)?/i, '')
      .replace(/\b(?:(?:for|on)\s+)?(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d\d-\d\d)\b/i, '')
      .replace(/\b(?:at\s+)?\d{1,2}(?::\d\d(?:\s*[ap]m)?|\s*[ap]m)\b|\bat\s+\d{1,2}\b/i, '')
      .trim().replace(/^to\s+/i, '').trim()
    if (!title) return 'Include a title, like “Add a to-do to print insurance tomorrow”.'
    const at = timeIn(text)
    const todo = /remind me|to-?do|reminder/i.test(text) || at === undefined
    if (/remind me|reminder/i.test(text) && at === undefined) return 'Include a time for your reminder, like “Remind me to call Sam tomorrow at 10:00”.'
    store.propose({ command: 'add', fields: { title, day, time: at === undefined ? '' : clock(at),
      kind: todo ? 'todo' : 'event', reminder: /remind me|reminder/i.test(text) ? 0 : null } }, today, session, turn)
    return 'I can add this to your plan once you approve it.'
  }
  if (intent === 'done' || intent === 'delete') {
    const name = text.replace(/^.*?\b(mark|complete|cancel|delete|remove)\s+/i, '')
      .replace(/^(?:the |my )?(?:to-?do|event|reminder|appointment)\s+/i, '')
      .replace(/\s+(?:as )?(?:done|complete)$/i, '').replace(/^(?:the |my )/i, '')
    const items = store.search(name, today, intent === 'done').filter(item => !item.done)
    if (!name || items.length !== 1) return 'I couldn’t match exactly one item. Check the title in Planner.'
    const item = items[0]!
    store.propose({ command: intent, id: item.id, occurrence: item.day }, today, session, turn)
    return 'Please check the item and date before you approve.'
  }
  if (intent !== 'move') throw new Error('Ask about your calendar or a to-do.')
  const name = text.slice(0, -target.length).replace(/^.*?\b(?:move|reschedule|postpone)\s+/i, '')
    .replace(/\s+(to|until|for)\s+$/i, '').replace(/\b(the|my|a|an|about|please)\b/gi, ' ').trim()
  if (!name) return 'Which item should I move? Include its title.'
  const matches = store.search(name, today).filter(e => !e.done)
  if (matches.length !== 1) return matches.length ? 'I found more than one match. Open Planner and pick the one to move.'
    : 'I couldn’t find that item. Check the title in Planner.'
  const item = matches[0]!
  const exact = timeIn(/^\d{1,2}$/.test(target) ? 'at ' + target : target)
  if (!requested) {
    if (/\bnext week\b/i.test(target)) day = shift(item.day, 7)
    else if (exact !== undefined || /\b(morning|afternoon|evening)\b/i.test(target)) day = item.day
    else return 'Include a day or time, like “Move the call to tomorrow at 10:00”.'
  }
  const morning = /\bmorning\b/i.test(target)
  const preferred = morning && /\bcalls?\b/i.test(item.title)
    ? preferences.flatMap(p => p.split(/\n|[.!?]\s/)).filter(line => /\bcalls?\b/i.test(line) &&
      /\b(after|from|no earlier than|not before)\b/i.test(line)).map(timeIn).find(n => n !== undefined)
    : undefined
  let time = exact ?? (morning ? Math.max(540, preferred ?? 0) : /afternoon/i.test(target) ? 780 :
    /evening/i.test(target) ? 1080 : item.time ? minute(item.time) : undefined)
  if (time !== undefined && item.kind === 'event') {
    const entries = store.list(day, day).filter(e => e.id !== item.id || e.day !== item.day)
    const limit = morning ? 720 : 1440
    if (exact === undefined) while (time + item.minutes <= limit && !free(entries, time, item.minutes)) time += 15
    if (time + item.minutes > limit || !free(entries, time, item.minutes))
      return 'That slot isn’t free. Try another time or choose one in Planner.'
  }
  const slot = time === undefined ? '' : clock(time)
  if (item.day === day && item.time === slot) return 'That’s already on your plan for that time.'
  store.propose({ command: 'move', id: item.id, occurrence: item.day, version: item.version, day, time: slot }, today, session, turn)
  const reason = preferred !== undefined && exact === undefined ? 'You prefer calls after ' + clock(preferred) + '. ' : ''
  return reason + 'I’d suggest ' + label(day) + (slot ? ' at ' + slot : '') + '. Nothing moves until you approve.'
}
