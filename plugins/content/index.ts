import { localDay, now } from '@alrai/kit'
import manifest from './plugin.json' with { type: 'json' }
import { calendar, commonPlatforms, type Calendar, type CalendarQuery, type Change, type ChangeResult, type List, type Piece, type Request, type Script, type ScriptHistory } from './content.ts'
import { list, readContent, withContent } from './engine/store.ts'

export type * from './content.ts'
export { manifest }
type Purge = { command: 'purge', id: string, version?: number }
type Input = Change | Purge | List | CalendarQuery | { command: 'script' | 'approve' | 'cancel', id: string }
  | { command: 'script-history', id: string, version?: number }
  | { command: 'pending' | 'platforms' } | { command: 'propose', change: Change }

export function content(home: string, input: Purge): { purged: string }
export function content(home: string, input: List): Piece[]
export function content(home: string, input: { command: 'platforms' }): string[]
export function content(home: string, input: CalendarQuery): Calendar
export function content(home: string, input: { command: 'script', id: string }): Script
export function content(home: string, input: { command: 'script-history', id: string, version?: number }): ScriptHistory
export function content(home: string, input: Change | { command: 'approve', id: string }): ChangeResult
export function content(home: string, input: { command: 'cancel', id: string }): { cancelled: string }
export function content(home: string, input: { command: 'pending' }): Request[]
export function content(home: string, input: { command: 'propose', change: Change }): Request & { reused?: boolean }
export function content(home: string, input: Input) {
  if (!Object.hasOwn(manifest.commands, input.command)) throw new Error('Unknown Content Studio command.')
  switch (input.command) {
    case 'platforms': return readContent(home, store => store ? [...store.platforms().values()] : commonPlatforms)
    case 'ideas':
    case 'pieces':
    case 'trash': return readContent(home, store => list(input, store))
    case 'calendar': return readContent(home, store =>
      calendar(input, localDay(now(home)), list({ command: 'pieces', platform: input.platform }, store)))
    case 'script-history':
    case 'script': return readContent(home, store => {
      if (!store) throw new Error('No pieces yet. Develop an idea first.')
      const piece = store.get(input.id)
      return input.command === 'script-history' ? store.history(piece, input.version) : store.script(piece)
    })
    case 'pending': return readContent(home, store => store?.pending() ?? [])
    case 'purge': return withContent(home, store => store.purge(input.id, input.version), true)
    case 'propose': {
      const spec = manifest.commands[input.change.command]
      if (!spec?.tool || !spec.requiresApproval) throw new Error('Choose a Content Studio change for approval.')
      return withContent(home, store => store.propose(input.change))
    }
    case 'cancel': return withContent(home, store => {
      store.take(input.id)
      return { cancelled: input.id }
    })
    case 'approve': return withContent(home, store => {
      const request = store.take(input.id)
      return store.apply(request.change, request)
    })
    default: return withContent(home, store => store.apply(input))
  }
}
