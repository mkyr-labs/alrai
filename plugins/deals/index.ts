import manifest from './plugin.json' with { type: 'json' }
import { withDeals } from './engine/store.ts'
import { DealsError, pipeline, type Change } from './engine/fields.ts'

export { manifest }
export type * from './engine/fields.ts'
export { amount, openTotals, stages } from './engine/fields.ts'
type Read =
  | { command: 'clients', query?: string }
  | { command: 'client', id: string }
  | { command: 'contact', id: string, field: 'email' | 'phone' }
  | { command: 'pipeline' | 'due' | 'trash' | 'pending' | 'directory' }
  | { command: 'overview', client?: string, query?: string, view?: string }
type Proposal = { command: 'propose', change: Change, session?: string, turn?: string }
export type Input = Read | Change | Proposal
  | { command: 'purge', id: string, version?: number, dealCount?: number }
  | { command: 'approve' | 'cancel', id: string }

const commands = manifest.commands

// Enforce the manifest at the engine boundary, including callers that don't
// validate schema types. Direct CLI edits can omit a required version.
function validate(input: Input, cli = false) {
  if (!input || typeof input.command !== 'string' || !Object.hasOwn(commands, input.command))
    throw new DealsError('Unknown Deals & clients command.')
  const spec = commands[input.command]
  const fields: Record<string, { type: string }> = spec.arguments
  if (spec.required.some(key => !(cli && key === 'version') && !Object.hasOwn(input, key)))
    throw new DealsError('Check the required fields. Use the latest version for changes.')
  for (const [key, value] of Object.entries(input)) {
    if (key === 'command') continue
    const type = fields[key]?.type
    const valid = type === 'integer' ? Number.isSafeInteger(value) && Number(value) >= (key === 'dealCount' ? 0 : 1)
      : value !== null && typeof value === type
    if (!Object.hasOwn(fields, key) || !valid)
      throw new DealsError('Check the fields for this command.')
  }
  if ((input.command === 'edit' || input.command === 'client-edit') &&
      !Object.keys(input).some(key => !['command', 'id', 'version'].includes(key)))
    throw new DealsError('Choose at least one field to change.')
  return spec
}

function execute(home: string, input: Input, cli: boolean) {
  const spec = validate(input, cli)
  return withDeals(home, 'readOnly' in spec && spec.readOnly, store => {
    switch (input.command) {
      case 'clients': return store.clients(input.query)
      case 'directory': return store.directory()
      case 'client': return store.detail(input.id)
      case 'contact': return store.contact(input.id, input.field)
      case 'pipeline': return pipeline(store.deals())
      case 'due': return { today: store.today, deals: store.due(), clients: store.dueClients() }
      case 'overview': return store.overview(input.client, input.query, input.view)
      case 'trash': return store.trash()
      case 'purge': return store.purge(input.id, input.version, input.dealCount)
      case 'propose': {
        const change = input.change
        const action = validate(change)
        if (!action.requiresApproval || !action.tool) throw new DealsError('Choose a change for review.')
        return store.propose(change, input.session, input.turn)
      }
      case 'pending': return store.pending()
      case 'cancel': store.take(input.id); return { cancelled: input.id }
      case 'approve': return store.approve(input.id)
      default: return store.prepare(input).apply()
    }
  }, input.command === 'purge')
}

export function deals(home: string, input: Proposal): { id: string, reused?: boolean }
export function deals(home: string, input: Input): ReturnType<typeof execute>
export function deals(home: string, input: Input) {
  return execute(home, input, false)
}

export function cliCommand(home: string, input: Input) {
  return execute(home, input, true)
}
