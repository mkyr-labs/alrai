import { localDay } from '@alrai/kit/day'

export const colours = ['steel', 'matcha', 'brass', 'indigo'] as const
export const repeats = ['none', 'daily', 'weekly', 'monthly'] as const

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

export type Entry = Fields & { id: string, version: number, start: string, done: boolean }
export type Target = { id: string, occurrence?: string, version?: number }
export type Add = Pick<Fields, 'title' | 'day'> & Partial<Fields>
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

export type Decision = { command: 'approve', id: string, day?: string, time?: string } | { command: 'cancel', id: string }

export function date(day: string) {
  const d = new Date(day + 'T12:00:00')
  if (typeof day !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(day) || localDay(+d) !== day)
    throw new Error('Choose a valid date (YYYY-MM-DD).')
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

// Always count from the original date. Jan 31 → Feb 28 → Mar 31.
export function nextDay(item: Fields, from: string) {
  if (from <= item.day) return item.day
  if (item.repeat === 'none') return
  if (item.repeat === 'daily') return from
  const start = date(item.day)
  const current = date(from)
  if (item.repeat === 'weekly') return shift(from, (start.getDay() - current.getDay() + 7) % 7)
  const n = (current.getFullYear() - start.getFullYear()) * 12 + current.getMonth() - start.getMonth()
  const day = month(item.day, n)
  return day >= from ? day : month(item.day, n + 1)
}

export function fields(input: Add): Fields {
  const { title, day, time = '', kind = time ? 'event' : 'todo', minutes = 60,
    detail = '', colour = 'steel', repeat = 'none', reminder = null } = input
  date(day)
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
