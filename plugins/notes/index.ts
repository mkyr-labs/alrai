import manifest from './plugin.json' with { type: 'json' }
import { NoteChanged, open, prepare, type Change, type Note, type Summary } from './engine/markdown.ts'
import { apply, list, pending, propose, purge, search, take, withNotes, type Filters, type Request } from './engine/store.ts'

export { manifest }
export type { Change, Filters, Note, Request, Summary }
type List = Filters & ({ command: 'list' } | { command: 'search', query: string })
type Read = { command: 'read', id: string, trash?: boolean }
type Proposal = { command: 'propose', change: Change, session?: string, turn?: string }
type Purge = { command: 'purge', id: string, version?: string }
type Input = Read | List | Change | Purge | { command: 'pending' } | Proposal
  | { command: 'approve' | 'cancel', id: string }

function validate(input: Input, changeOnly = false) {
  if (!input || !Object.hasOwn(manifest.commands, input.command)) throw new Error('Unknown Notes command.')
  const spec = manifest.commands[input.command]
  if (changeOnly && !(spec.tool && spec.requiresApproval)) throw new Error('Choose a note change to propose.')
  const fields: Record<string, { type: string }> = spec.arguments
  const args: Record<string, unknown> = input
  for (const key of spec.required) {
    if (args[key] === undefined || args[key] === '') throw new Error(key === 'version'
      ? 'Read the note and include its version.' : 'Provide ' + key + '.')
  }
  for (const [key, value] of Object.entries(input)) {
    if (key === 'command') continue
    if (!Object.hasOwn(fields, key)) throw new Error('Unknown Notes field: ' + key)
    if (value === undefined) continue
    const type = Array.isArray(value) ? 'array' : typeof value
    if (value === null || type !== fields[key]!.type) throw new Error('Check the value for ' + key + '.')
  }
}

function describe(change: Change, note: Note, before?: Note) {
  const name = '“' + (before ?? note).title + '”'
  switch (change.command) {
    case 'add': return ['Add ' + name, change.tags?.length && 'Tags: ' + change.tags.join(', '), change.text].filter(Boolean).join('\n')
    case 'edit': {
      const fields = (item: Note) => [
        change.title !== undefined && 'Title · ' + item.title,
        change.tags && 'Tags · ' + (item.tags.join(', ') || 'none'),
        change.text !== undefined && (item.text || '(empty)'),
      ].filter(Boolean).join('\n')
      return { title: 'Edit ' + name, before: fields(before!), after: fields(note) }
    }
    case 'append': return 'Append to ' + name + '\n' + change.text
    case 'pin': return (change.pinned === false ? 'Unpin ' : 'Pin ') + name
    case 'archive': return (change.archived === false ? 'Unarchive ' : 'Archive ') + name
    case 'tag': return (change.remove ? 'Remove “' + change.tag + '” from ' : 'Add “' + change.tag + '” to ') + name
    case 'delete': return 'Move ' + name + ' to the trash'
    case 'restore': return 'Restore ' + name + ' from the trash'
  }
}

export function notes(home: string, input: List): Summary[]
export function notes(home: string, input: Purge): { purged: string }
export function notes(home: string, input: Read | Change | { command: 'approve', id: string }): Note
export function notes(home: string, input: Proposal): Request
export function notes(home: string, input: { command: 'pending' }): Request[]
export function notes(home: string, input: { command: 'cancel', id: string }): { cancelled: string }
export function notes(home: string, input: Input) {
  validate(input)
  if (input.command === 'read') return open(home, input.id, input.trash).note
  if (input.command === 'pending') return pending(home)
  if (input.command === 'search') return search(home, input, input.query)
  return withNotes(home, db => {
    switch (input.command) {
      case 'list': return list(home, db, input)
      case 'purge': return purge(home, db, input.id, input.version)
      case 'propose': {
        const { change } = input
        validate(change, true)
        const { before, note } = prepare(home, change)
        const target = before ? { ...change, version: before.version } : change
        return propose(db, target, describe(change, note, before), input.session, input.turn)
      }
      case 'cancel': take(db, input.id); return { cancelled: input.id }
      case 'approve': {
        const change = take(db, input.id)
        validate(change, true)
        // These requests change one setting on the latest note. Keep the
        // fresh version check in apply in case an editor saves during approval.
        if (change.command === 'tag' || change.command === 'pin' || change.command === 'archive') delete change.version
        try {
          return apply(home, db, prepare(home, change))
        } catch (error) {
          if (error instanceof NoteChanged) throw new Error('This note changed after the request. Cancel it and ask again.')
          throw error
        }
      }
      default: return apply(home, db, prepare(home, input))
    }
  }, input.command === 'purge')
}
