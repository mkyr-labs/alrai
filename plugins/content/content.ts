import { displayDate, localDay } from '@alrai/kit/day'

export const commonPlatforms = ['YouTube', 'TikTok', 'Instagram', 'LinkedIn', 'X', 'Threads', 'Facebook',
  'Instagram Reels', 'YouTube Shorts', 'Pinterest', 'Twitch', 'Bluesky', 'Substack']

export type Format = 'post' | 'short-video' | 'long-video' | 'thread'
export type Stage = 'idea' | 'scripting' | 'ready' | 'scheduled' | 'posted'
export type Piece = {
  id: string, version: number, title: string, tag: string, format: Format | null, platform: string | null,
  stage: Stage, plannedDay: string | null, postedDay: string | null, link: string | null,
  scriptPath: string | null, deletedAt: string | null
}

export type Script = { id: string, title: string, scriptPath: string, text: string, version: string }
export type ScriptHistory = { current: Script, versions: { version: number, at: string }[], previous?: string }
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
  | { command: 'copy', id: string, version: string, platform: string }
  | (Target & (
    | { command: 'edit', title?: string, tag?: string, format?: Format, platform?: string }
    | { command: 'develop', format: Format, platform: string }
    | { command: 'stage', stage: 'scripting' | 'ready' }
    | { command: 'schedule', day: string, platform?: string }
    | { command: 'posted', link?: string, day?: string }
    | { command: 'delete' | 'restore' }
  ))
export type Request = { id: string, summary: string, change: Change, requestedDay?: string, stale?: string }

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

export function summary(change: Change, before: Piece | undefined, after: Piece, requestedDay?: string) {
  if (change.command === 'idea') return 'Save idea · ' + after.title + (after.tag && ' · #' + after.tag)
  if (!before) throw new Error('Choose an idea or piece first.')
  const piece = [after.title, after.platform].filter(Boolean).join(' · ')
  const day = (value: string | null) => value && displayDate(value, requestedDay)
  const fromTo = (was: string | null, next: string | null) => was && was !== next ? was + ' → ' + next : next
  switch (change.command) {
    case 'develop':
      return ['Develop idea', after.title, change.format.replace('-', ' '), after.platform].join(' · ')
    case 'copy':
      return ['Copy piece and current script', after.title, fromTo(before.platform, after.platform),
        after.stage === 'ready' ? 'Ready to schedule' : 'Scripting'].join(' · ')
    case 'edit': {
      const details = [before.stage === 'idea' ? 'Edit idea' : 'Edit piece', before.title]
      if (before.title !== after.title) details.push('New title “' + after.title + '”')
      if (before.tag !== after.tag)
        details.push(after.tag ? 'Tag ' + fromTo(before.tag && '#' + before.tag, '#' + after.tag) : 'Remove tag #' + before.tag)
      if (before.format !== after.format) details.push('Format ' + fromTo(before.format, after.format)?.replaceAll('-', ' '))
      if (before.platform !== after.platform) details.push('Platform ' + fromTo(before.platform, after.platform))
      return details.join(' · ')
    }
    case 'script-write':
      return 'Replace the entire script · ' + piece + '\nAny previous draft will be kept.\n\n' + change.text
    case 'stage': {
      const back = 'Move back to ' + after.stage
      if (before.postedDay) {
        const planned = before.plannedDay ? `, planned day (${day(before.plannedDay)})` : ''
        return `${back} and remove the posted day (${day(before.postedDay)})${planned} and link · ${piece} · ${before.link}`
      }
      if (before.plannedDay) return `${back} and remove the planned day (${day(before.plannedDay)}) · ${piece}`
      return (after.stage === 'ready' ? 'Mark as ready' : back) + ' · ' + piece
    }
    case 'schedule':
      return [before.plannedDay ? 'Reschedule' : 'Schedule', after.title,
        fromTo(before.platform, after.platform), fromTo(day(before.plannedDay), day(after.plannedDay))].join(' · ')
    case 'posted':
      return [before.postedDay ? 'Correct posting details' : 'Mark as posted', piece,
        fromTo(day(before.postedDay), day(after.postedDay)), fromTo(before.link, after.link)].join(' · ')
    case 'delete':
    case 'restore': {
      const action = change.command === 'restore' ? 'Restore from trash'
        : after.scriptPath ? 'Move to trash and keep the script' : 'Move to trash'
      return [action, piece, after.tag && '#' + after.tag, after.format?.replace('-', ' '), after.stage,
        day(after.postedDay ?? after.plannedDay), after.link].filter(Boolean).join(' · ')
    }
  }
}
