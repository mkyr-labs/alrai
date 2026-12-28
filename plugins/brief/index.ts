import { localDay, now } from '@alrai/kit'
import manifest from './plugin.json' with { type: 'json' }
import {
  apply, history, pending, prepare, propose, read, settings, show, take, write,
  type Change, type Page, type Settings,
} from './engine/store.ts'

export { manifest }
export type { Change, Page, Settings }
type Input = Change | { command: 'show', day?: string } | { command: 'history' | 'pending' | 'settings' }
  | { command: 'propose', change: Change } | { command: 'approve' | 'cancel', id: string }

export function brief(home: string, input: { command: 'today' }): Page
export function brief(home: string, input: { command: 'show', day?: string }): Page | null
export function brief(home: string, input: { command: 'history' }): ReturnType<typeof history>
export function brief(home: string, input: { command: 'settings' } | Extract<Change, { command: 'configure' }>): Settings
export function brief(home: string, input: { command: 'propose', change: Change }): ReturnType<typeof propose>
export function brief(home: string, input: { command: 'pending' }): ReturnType<typeof pending>
export function brief(home: string, input: { command: 'approve', id: string }): Page | Settings
export function brief(home: string, input: { command: 'cancel', id: string }): { cancelled: string }
export function brief(home: string, input: Input) {
  if (!Object.hasOwn(manifest.commands, input.command)) throw new Error('Unknown Daily brief command.')
  switch (input.command) {
    case 'show': return show(home, input.day ?? localDay(now(home)))
    case 'history': return history(home)
    case 'settings': return read(home, settings)
    case 'pending': return read(home, db => pending(localDay(now(home)), db))
    case 'cancel': return write(home, db => {
      take(db, input.id)
      return { cancelled: input.id }
    })
    case 'approve': return write(home, db => apply(db, home, now(home), take(db, input.id)))
    case 'propose': return write(home, db => propose(db, home, prepare(db, now(home), input.change)))
    case 'today':
    case 'configure': {
      const at = now(home)
      return write(home, db => apply(db, home, at, prepare(db, at, input)))
    }
  }
}
