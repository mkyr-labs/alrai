import { localDay } from '@alrai/kit/day'

export const colours = ['steel', 'matcha', 'brass', 'indigo'] as const
export const repeats = ['none', 'daily', 'weekdays', 'weekly', 'monthly'] as const

export interface Fields {
  title: string
  kind: 'event' | 'todo'
  day: string
  time: string
  minutes: number
  detail: string
  colour: typeof colours[number]
  repeat: typeof repeats[number]
  reminder: number | null
}

export type Entry = Fields & { id: string, version: number, start: string, done: boolean, doneOn?: string }
export type Target = { id: string, occurrence?: string, version?: number }
export type Add = Pick<Fields, 'title'> & Partial<Fields>
export type Change =
  | { command: 'add', fields: Add }
  | (Target & (
    | { command: 'move', day: string, time?: string }
    | { command: 'edit', fields: Partial<Fields> }
    | { command: 'done', done?: boolean }
    | { command: 'delete', series?: boolean }
  ))
export type Request = { id: string, session: string, turn: string, change: Change, before?: Entry, after?: Fields }
export function describe(item: Fields) {
  return [item.kind, item.title, item.day, item.time, item.minutes && item.minutes + ' minutes',
    item.repeat !== 'none' && item.repeat, item.reminder !== null && 'remind ' + item.reminder + ' minutes before',
    item.detail].filter(Boolean).join(' · ')
}

export function scope({ before, change }: Request) {
  if (!before || before.repeat === 'none') return ''
  if (change.command === 'edit' && change.fields.repeat === 'none') return 'Stop repeating here. Earlier dates stay.'
  return change.command === 'edit' || (change.command === 'delete' && change.series)
    ? 'Whole series' : 'This date only'
}

// Edits refer to the series anchor. A move refers to the selected occurrence.
export function editChanges(before: Entry, after: Fields) {
  const original = { ...before, day: after.repeat === 'none' ? before.day : before.start }
  const labels: Record<keyof Fields, string> = {
    title: 'Title', day: 'Date', time: 'Time', kind: 'Type', repeat: 'Repeat', detail: 'Details',
    minutes: 'Minutes', colour: 'Colour', reminder: 'Reminder (min before)',
  }
  const value = (v: Fields[keyof Fields]) => v === null || v === '' ? 'none' : String(v)
  return (Object.keys(labels) as (keyof Fields)[]).filter(key => original[key] !== after[key])
    .map(key => ({ key, label: labels[key], from: value(original[key]), to: value(after[key]) }))
}

export function summary(request: Request) {
  const { before, after, change } = request
  if (change.command === 'edit' && before && after) {
    const changes = editChanges(before, after).map(c => c.label + ' · ' + c.from + ' → ' + c.to)
    return [before.title === after.title && before.title, ...changes, scope(request)].filter(Boolean).join(' · ')
  }
  const details = [before, after].map(item => item && describe(item)).filter(Boolean).join(' → ')
  return [details, scope(request)].filter(Boolean).join(' · ')
}

export type Decision = { command: 'approve', id: string, day?: string, time?: string } | { command: 'cancel', id: string }

export function date(day: string) {
  const d = new Date(day + 'T12:00:00')
  if (typeof day !== 'string' || !/^[12]\d{3}-\d\d-\d\d$/.test(day) || localDay(+d) !== day)
    throw new Error('Choose a valid date from 1000 to 2999 (YYYY-MM-DD).')
  return d
}

export const shift = (day: string, n: number) => localDay(+date(day), n)
export const monday = (day: string) => shift(day, -((date(day).getDay() + 6) % 7))
export const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
const pad = (n: number) => String(n).padStart(2, '0')
export const clock = (n: number) => pad(Math.floor(n / 60)) + ':' + pad(n % 60)

export function month(day: string, n: number) {
  const d = date(day)
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0, 12)
  last.setDate(Math.min(last.getDate(), d.getDate()))
  return localDay(+last)
}

// Use the original anchor even when the previous month was shorter.
export function latestDue(item: Fields, today: string) {
  if (item.repeat === 'weekdays') {
    const weekday = date(today).getDay()
    const due = shift(today, weekday === 0 ? -2 : weekday === 6 ? -1 : 0)
    return due >= item.day ? due : nextDay(item, today)!
  }
  if (item.day >= today || item.repeat === 'none') return item.day
  if (item.repeat === 'daily') return today
  if (item.repeat === 'weekly')
    return shift(today, -((date(today).getDay() - date(item.day).getDay() + 7) % 7))
  const n = monthsBetween(item.day, today)
  const current = month(item.day, n)
  return current <= today ? current : month(item.day, n - 1)
}

function monthsBetween(from: string, to: string) {
  const start = date(from)
  const end = date(to)
  return (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth()
}

// Always count from the original date. Jan 31 → Feb 28 → Mar 31.
export function nextDay(item: Fields, from: string) {
  if (item.repeat === 'weekdays') {
    const start = from < item.day ? item.day : from
    const weekday = date(start).getDay()
    return shift(start, weekday === 0 ? 1 : weekday === 6 ? 2 : 0)
  }
  if (from <= item.day) return item.day
  if (item.repeat === 'none') return
  if (item.repeat === 'daily') return from
  if (item.repeat === 'weekly') return shift(from, (date(item.day).getDay() - date(from).getDay() + 7) % 7)
  const n = monthsBetween(item.day, from)
  const day = month(item.day, n)
  return day >= from ? day : month(item.day, n + 1)
}

export function fields(input: Add): Fields {
  const { title, day = '', time = '', kind = time ? 'event' : 'todo', minutes = 60,
    detail = '', colour = 'steel', repeat = 'none', reminder = null } = input
  if (day !== '') date(day)
  else if (kind !== 'todo' || time || repeat !== 'none' || reminder !== null)
    throw new Error('Choose a date for events, times, repeats and reminders.')
  if (typeof title !== 'string' || !title.trim() || title.length > 200 || /[\r\n\0]/.test(title))
    throw new Error('Use a title of 1 to 200 characters.')
  if (typeof detail !== 'string' || detail.length > 500 || detail.includes('\0'))
    throw new Error('Use up to 500 characters for details.')
  if (!['event','todo'].includes(kind) || !repeats.includes(repeat) || !colours.includes(colour))
    throw new Error('Check the type, colour and repeat.')
  if (typeof time !== 'string' || ((time || kind === 'event') && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)))
    throw new Error('Choose a time (HH:MM).')
  if (kind === 'event' && (!Number.isInteger(minutes) || minutes < 1 || minutes + minute(time) > 1440))
    throw new Error('Choose an end after the start, by midnight.')
  if (reminder !== null && (!time || !Number.isInteger(reminder) || reminder < 0 || reminder > 1440))
    throw new Error('Set a time and choose a reminder up to one day before.')
  return { title: title.trim(), day, kind, time, minutes: kind === 'todo' ? 0 : minutes, detail, colour, repeat, reminder }
}
