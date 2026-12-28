import manifest from './plugin.json' with { type: 'json' }
import { withDeals } from './engine/store.ts'
import { DealsError, type ClientAdd } from './engine/fields.ts'

export { manifest }
export type * from './engine/fields.ts'
export type Input = { command: 'clients', query?: string } | { command: 'client', id: string } | ClientAdd

export function deals(home: string, input: Input) {
  if (!Object.hasOwn(manifest.commands, input.command)) throw new DealsError('Unknown Deals & clients command.')
  return withDeals(home, store => {
    switch (input.command) {
      case 'clients': return store.clients(input.query)
      case 'client': return store.client(input.id)
      case 'client-add': return store.addClient(input)
    }
  })
}
