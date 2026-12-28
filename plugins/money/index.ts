import { localDay, now } from '@alrai/kit'
import manifest from './plugin.json' with { type: 'json' }
import { period, totals, type Entry, type Group, type Period } from './engine/ledger.ts'
import { readLedger, withLedger, type Change } from './engine/store.ts'

export { manifest }
export type * from './engine/ledger.ts'
export type { Change }
type List = { command: 'list', trash?: boolean } & Period
type Totals = { command: 'totals', by?: Group } & Period
type Input = List | Totals | Change

// Validate the command boundary for CLI, desktop and untrusted connector calls alike.
function check(input: Input) {
  if (!input || !Object.hasOwn(manifest.commands, input.command)) throw new Error('Unknown Money command.')
  const spec = manifest.commands[input.command]
  const args: Record<string, { type: string, enum?: string[] }> = spec.arguments
  for (const key of spec.required) {
    if (!Object.hasOwn(input, key)) throw new Error(`Provide ${key} for this Money command.`)
  }
  for (const [key, value] of Object.entries(input)) {
    if (key === 'command') continue
    const arg = args[key]
    if (!Object.hasOwn(args, key) || !arg) throw new Error('Check the fields for this Money command.')
    if (arg.type === 'integer' ? !Number.isSafeInteger(value) || Number(value) < 1 : typeof value !== arg.type || value === null)
      throw new Error(`Check the value for ${key}.`)
    if (arg.enum && !arg.enum.includes(String(value))) throw new Error(`For ${key}, choose ${arg.enum.join(' or ')}.`)
  }
}

export function money(home: string, input: List): Entry[]
export function money(home: string, input: Totals): ReturnType<typeof totals>
export function money(home: string, input: Change): Entry
export function money(home: string, input: Input) {
  check(input)
  const today = localDay(now(home))
  if (input.command === 'list' || input.command === 'totals') {
    const range = period(input, today)
    const rows = readLedger(home, today, store => store?.list(range, input.command === 'list' && input.trash) ?? [])
    return input.command === 'list' ? rows : totals(rows, input.by)
  }
  return withLedger(home, today, store => store.apply(input))
}
