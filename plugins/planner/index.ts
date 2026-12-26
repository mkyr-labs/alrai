import { localDay, now } from '@alrai/kit'
import manifest from './plugin.json' with { type: 'json' }
import { monday, shift, type Change, type Decision, type Entry, type Request } from './calendar.ts'
import { ask, type Question } from './engine/ask.ts'
import { planIntent } from './intent.ts'
import { withPlan } from './engine/store.ts'

export type * from './calendar.ts'
export { manifest }
export type View = { today: Entry[], items: Entry[], todos: Entry[], pending: Request[] }
type Read =
  | { command: 'list', from: string, to?: string }
  | { command: 'today' }
  | { command: 'search', query: string }
  | { command: 'reminders', since?: string }
type Ask = { command: 'ask' } & Question
type Input = Ask | Read | Change | Decision | { command: 'view', day?: string }
  | { command: 'pending' } | { command: 'propose', change: Change }

export function planner(home: string, input: Ask): string
export function planner(home: string, input: Read): Entry[]
export function planner(home: string, input: Change): Entry
export function planner(home: string, input: Decision): Entry | undefined
export function planner(home: string, input: { command: 'view', day?: string }): View
export function planner(home: string, input: { command: 'pending' }): Request[]
export function planner(home: string, input: { command: 'propose', change: Change }): Request
export function planner(home: string, input: Input) {
  if (!manifest.commands.includes(input.command)) throw new Error('Unknown Planner command.')
  const at = now(home)
  const today = localDay(at)
  return withPlan(home, store => {
    switch (input.command) {
      case 'ask': return ask(store, input, today)
      case 'today': return store.list(today, today)
      case 'list': return store.list(input.from, input.to ?? input.from)
      case 'search': return store.search(input.query, today)
      case 'view': {
        const first = monday((input.day || today).slice(0, 7) + '-01')
        return { today: store.list(today, today), items: store.list(first, shift(first, 41)),
          todos: store.search('', today, true), pending: store.pending() }
      }
      case 'reminders': {
        // Compare instants but construct the due time in the current local zone.
        const end = Date.parse(at)
        const since = input.since ? Date.parse(input.since) : NaN
        const start = since <= end ? Math.max(end - 86400000, since) : Math.floor(end / 60000) * 60000 - 1
        return store.list(localDay(start), localDay(at, 2)).filter(item => {
          if (item.done || item.reminder === null) return false
          const due = Date.parse(item.day + 'T' + item.time) - item.reminder * 60000
          return due > start && due <= end
        })
      }
      case 'propose': return store.propose(input.change, today)
      case 'pending': return store.pending()
      case 'cancel': store.take(input.id); return
      case 'approve': {
        const { change } = store.take(input.id)
        if (change.command === 'move') {
          change.day = input.day ?? change.day
          change.time = input.time ?? change.time
        }
        return store.apply(change, today)
      }
      default: return store.apply(input, today)
    }
  })
}

export function planReply(home: string) {
  return (message: string, session: string, turn: string, preferences: string[]) =>
    planIntent(message) ? planner(home, { command: 'ask', message, session, turn, preferences }) : undefined
}
