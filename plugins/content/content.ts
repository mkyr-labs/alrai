import { localDay } from '@alrai/kit/day'

export type Format = 'post' | 'short-video' | 'long-video' | 'thread'
export type Stage = 'idea' | 'scripting' | 'ready' | 'scheduled' | 'posted'
export type Piece = {
  id: string, version: number, title: string, tag: string, format: Format | null, platform: string | null,
  stage: Stage, plannedDay: string | null, postedDay: string | null, link: string | null,
  scriptPath: string | null, deletedAt: string | null
}

export type Script = { id: string, title: string, scriptPath: string, text: string, version: string }
export type ChangeResult = Piece & { previousScriptPath?: string }
export type Period = 'week' | 'month'
export type List =
  | { command: 'ideas', tag?: string }
  | { command: 'pieces', platform?: string, stage?: Exclude<Stage, 'idea'> }
  | { command: 'trash' }
export type CalendarQuery = { command: 'calendar', period?: Period, day?: string, platform?: string }
export type Calendar = { today: string, from: string, to: string, pieces: (Piece & { day: string })[] }

type Target = { id: string, version?: number }
export type Change =
  | { command: 'idea', title: string, tag?: string }
  | { command: 'script-write', id: string, version: string, text: string }
  | (Target & (
    | { command: 'edit', title?: string, tag?: string, format?: Format, platform?: string }
    | { command: 'develop', format: Format, platform: string }
    | { command: 'stage', stage: 'scripting' | 'ready' }
    | { command: 'schedule', day: string, platform?: string }
    | { command: 'posted', link?: string, day?: string }
    | { command: 'delete' | 'restore' }
  ))
export type Request = { id: string, summary: string, change: Change }

export function date(day: string) {
  const d = new Date(day + 'T12:00:00')
  if (typeof day !== 'string' || !/^[12]\d{3}-\d\d-\d\d$/.test(day) || localDay(+d) !== day)
    throw new Error('Choose a valid date from 1000 to 2999 (YYYY-MM-DD).')
  return d
}

export function calendar(input: CalendarQuery, today: string, rows: Piece[]): Calendar {
  const { period = 'week', day = today } = input
  const d = date(day)
  let from: string, to: string
  if (period === 'week') {
    const weekday = (d.getDay() + 6) % 7
    from = localDay(+d, -weekday)
    to = localDay(+d, 6 - weekday)
  } else if (period === 'month') {
    from = day.slice(0, 8) + '01'
    to = localDay(d.setMonth(d.getMonth() + 1, 0))
  } else throw new Error('Choose a week or a month.')
  const pieces = rows.flatMap(p => {
    const day = p.postedDay ?? p.plannedDay
    return day && day >= from && day <= to ? [{ ...p, day }] : []
  }).sort((a, b) => a.day.localeCompare(b.day) || a.platform!.localeCompare(b.platform!) || a.title.localeCompare(b.title))
  return { today, from, to, pieces }
}

export function describe(piece: Piece) {
  return [piece.title, piece.tag && '#' + piece.tag, piece.format, piece.platform, piece.stage,
    piece.postedDay ?? piece.plannedDay, piece.link].filter(Boolean).join(' · ')
}

export function summary(change: Change, before: Piece | undefined, after: Piece) {
  if (change.command === 'stage' && before?.stage === 'posted') {
    const planned = before.plannedDay ? `, planned day (${before.plannedDay})` : ''
    return `Move back to ${after.stage} and remove the posted day (${before.postedDay})${planned} and link · ${after.title} · ${before.link}`
  }
  switch (change.command) {
    case 'idea': return 'Save idea · ' + after.title + (after.tag && ' · #' + after.tag)
    case 'delete': return (after.scriptPath ? 'Move to trash and keep the script' : 'Move to trash') + ' · ' + describe(after)
    case 'restore': return 'Restore from trash · ' + describe(after)
    case 'script-write': return 'Replace the entire script for ' + describe(after) + '\n' + change.text
    default: return describe(before!) + ' → ' + describe(after)
  }
}
