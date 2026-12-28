import { localDay, now } from '@alrai/kit'
import manifest from './plugin.json' with { type: 'json' }
import { monday, shift, summary, type Add, type Change, type Decision, type Entry, type Request } from './calendar.ts'
import { withPlan } from './engine/store.ts'

export type * from './calendar.ts'
export { manifest }
export type View = { today: Entry[], items: Entry[], todos: Entry[], pending: Request[], linked?: Entry }
type ViewInput = { command: 'view', day?: string, itemId?: string }
type Read =
  | { command: 'list', from: string, to?: string }
  | { command: 'today' }
  | { command: 'search', query: string }
  | { command: 'reminders', since?: string, catchUp?: boolean }
type PublicChange = Change | ({ command: 'add' } & Add) | { command: 'edit', id: string, title: string }
type Proposal = { command: 'propose', change: PublicChange, session?: string, turn?: string }
type Input = Read | PublicChange | Decision | ViewInput
  | { command: 'pending' } | Proposal | { command: 'save', change: Change }

// The manifest's tool fields are flat. The editor and CLI also use the full
// versioned form for changes to a particular occurrence or series.
function normalize(input: PublicChange): Change {
  if (input.command === 'add' && !('fields' in input)) {
    const { command, ...fields } = input
    return { command, fields }
  }
  if (input.command === 'edit' && !('fields' in input))
    return { command: 'edit', id: input.id, fields: { title: input.title } }
  return input
}

export function planner(home: string, input: Read): Entry[]
export function planner(home: string, input: PublicChange | { command: 'save', change: Change }): Entry
export function planner(home: string, input: Decision): Entry | undefined
export function planner(home: string, input: ViewInput): View
export function planner(home: string, input: { command: 'pending' }): (Request & { summary: string })[]
export function planner(home: string, input: Proposal): Request & { reused?: boolean }
export function planner(home: string, input: Input) {
  if (!Object.hasOwn(manifest.commands, input.command)) throw new Error('Unknown Planner command.')
  const spec = manifest.commands[input.command]
  const at = now(home)
  const today = localDay(at)
  return withPlan(home, store => {
    switch (input.command) {
      case 'today': return store.list(today, today)
      case 'list': return store.list(input.from, input.to ?? input.from)
      case 'search': return store.search(input.query, today)
      case 'view': {
        const linked = input.itemId ? store.get({ id: input.itemId }, today) : undefined
        const first = monday((linked?.day || input.day || today).slice(0, 7) + '-01')
        return { today: store.list(today, today), items: store.list(first, shift(first, 41)),
          todos: store.search('', today, true), pending: store.pending(), ...(linked && { linked }) }
      }
      case 'reminders': {
        // Compare instants but construct the due time in the current local zone.
        const end = Date.parse(at)
        const since = input.since ? Date.parse(input.since) : NaN
        const start = since <= end ? Math.max(end - 86400000, since) : Math.floor(end / 60000) * 60000 - 1
        return store.list(localDay(start), localDay(at, 2)).filter(item => {
          if (item.done || item.reminder === null) return false
          const starts = Date.parse(item.day + 'T' + item.time)
          const due = starts - item.reminder * 60000
          return due <= end && (due > start || (input.catchUp && starts > end))
        })
      }
      case 'save': return store.apply(input.change, today)
      case 'propose': return store.propose(normalize(input.change), today, input.session, input.turn)
      case 'pending': return store.pending().map(item => ({ ...item, summary: summary(item) }))
      case 'cancel': store.take(input.id); return
      case 'approve': {
        const { change } = store.take(input.id)
        if (change.command === 'move') {
          change.day = input.day ?? change.day
          change.time = input.time ?? change.time
        }
        return store.apply(change, today)
      }
      default: return store.apply(normalize(input), today)
    }
  }, 'readOnly' in spec && spec.readOnly)
}
