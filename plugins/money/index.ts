import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { localDay, now, pathIn, save } from '@alrai/kit'
import manifest from './plugin.json' with { type: 'json' }
import { asCsv, FormatQuestion, parseCsv, preview, type Batch, type Csv, type Question } from './engine/csv.ts'
import { period, totals, type Entry, type Fields, type Group, type Period } from './engine/ledger.ts'
import { readLedger, withLedger, type Change, type Export, type Import, type Origin, type Request, type Store, type Write } from './engine/store.ts'

export { FormatQuestion, manifest }
export type * from './engine/ledger.ts'
export type { Change, Csv, Question, Request, Write }
export type Preview = ReturnType<typeof preview>
export type Imported = { imported: number, duplicates: number, skippedInTrash?: number, ids?: string[] }
export type Exported = { path: string, exported: number }
type List = { command: 'list', trash?: boolean } & Period
type Totals = { command: 'totals', by?: Group } & Period
export type Suggestions = ReturnType<Store['suggestions']>
type Purge = { command: 'purge', id: string, version?: number }
export type Input = List | Totals | Write | Purge | ({ command: 'preview' } & Csv)
  | { command: 'suggestions' }
  | { command: 'undoImport', ids: string[] }
  | ({ command: 'propose', change: Write } & Origin) | { command: 'pending' }
  | { command: 'approve', id: string } | { command: 'cancel', id: string }

// Validate the command boundary for CLI, desktop and untrusted connector calls alike.
function check(input: Input) {
  if (!input || typeof input.command !== 'string' || !Object.hasOwn(manifest.commands, input.command))
    throw new Error('Unknown Money command.')
  const spec = manifest.commands[input.command]
  const args: Record<string, { type: string, enum?: string[] }> = spec.arguments
  for (const key of spec.required) {
    if (!Object.hasOwn(input, key)) throw new Error(`Provide ${key} for this Money command.`)
  }
  for (const [key, value] of Object.entries(input)) {
    if (key === 'command') continue
    const arg = args[key]
    if (!Object.hasOwn(args, key) || !arg) throw new Error('Check the fields for this Money command.')
    if (arg.type === 'array') {
      if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string'))
        throw new Error('Choose an import to undo.')
      continue
    }
    if (arg.type === 'integer' ? !Number.isSafeInteger(value) || Number(value) < 1 : typeof value !== arg.type || value === null)
      throw new Error(`Check the value for ${key}.`)
    if (arg.enum && !arg.enum.includes(String(value))) throw new Error(`For ${key}, choose ${arg.enum.join(' or ')}.`)
  }
}

export function describe(item: Fields) {
  return [item.day, item.direction, item.amount, item.currency, item.kind, item.status,
    item.category && 'category ' + JSON.stringify(item.category), item.party && 'party ' + JSON.stringify(item.party),
    item.note && 'note ' + JSON.stringify(item.note)].filter(Boolean).join('  ')
}

function reviewEntry(item: Fields) {
  const incoming = item.direction === 'in'
  const kind = item.kind === 'refund' ? incoming ? 'refund received' : 'refund paid'
    : item.kind === 'transfer' ? incoming ? 'transfer in' : 'transfer out'
    : incoming ? 'income' : 'payment'
  const party = item.party ? (incoming ? ' from ' : ' to ') + JSON.stringify(item.party) : ''
  const category = item.category ? ' under ' + JSON.stringify(item.category) : ''
  const note = item.note ? ' with the note ' + JSON.stringify(item.note) : ''
  const status = item.status === 'planned' ? 'planned ' : ''
  const amount = item.amount + ' ' + item.currency
  const payment = kind === 'income' ? amount + ' in ' + status + 'income' : `a ${status}${amount} ${kind}`
  return `${payment}${party} on ${item.day}${category}${note}`
}

export function duplicates(count: number) {
  return count + (count === 1 ? ' likely duplicate' : ' likely duplicates')
}

export function describePreview(result: Preview) {
  const format = result.decimal === 'whole numbers' ? result.decimal : 'decimal ' + result.decimal
  const count = result.rows.length
  const header = `${count} ${count === 1 ? 'row' : 'rows'}, ${result.inCount} money in, ${result.outCount} money out. ` +
    `Dates ${result.dateOrder.toUpperCase()}, ${format}. ${result.newEntries} to import, ${result.skipped} to skip.`
  return [header, ...(result.directionLabel ? [result.directionLabel + '.'] : []),
    ...(result.directionWarning ? [result.directionWarning] : []),
    ...result.rows.map(row => {
      const action = row.undecided ? 'Choose keep or skip  ' : row.skip ? 'Skip likely duplicate  ' : row.duplicate ? 'Keep likely duplicate  ' : ''
      const saved = row.match ? '\n  ' + (row.match.trashed ? 'In trash' : 'Saved') + '  ' + describe(row.match) : ''
      return `Row ${row.record}  ${action}${describe(row)}` + saved
    })].join('\n')
}

function exportPath(home: string, from: string, to: string) {
  const month = from.slice(0, 7)
  let label = from + '-to-' + to
  if (from === '1000-01-01') label = to === '9999-12-31' ? 'all-dates' : 'through-' + to
  else if (to === '9999-12-31') label = 'from-' + from
  else if (from === to) label = from
  else if (from.endsWith('-01-01') && to === from.slice(0, 4) + '-12-31') label = from.slice(0, 4)
  else if (from.endsWith('-01') && period({ month }, from).to === to) label = month
  let path = pathIn(home, `money/money-${label}.csv`)
  for (let n = 2; existsSync(path); n++) path = pathIn(home, `money/money-${label}-${n}.csv`)
  return path
}

// Build the member's review and the operation from the same data under a write lock.
function prepare(home: string, store: Store, change: Write, parsed?: Batch) {
  if (change.command === 'import') {
    const batch = parsed ?? parseCsv(change, home)
    const result = preview(batch, store.sources())
    if (change.review !== undefined && change.review !== result.review)
      throw new Error('The ledger changed. Review the file again before importing.')
    if (result.pending.length)
      throw new Error('Choose keep or skip for each possible match before importing. Check ' +
        (result.pending.length === 1 ? 'row ' : 'rows ') + result.pending.join(', ') + '.')
    return {
      summary: 'Import CSV. ' + describePreview(result),
      apply() {
        const ids: string[] = []
        batch.rows.forEach(({ item, source }, i) => {
          const row = result.rows[i]!
          if (!row.skip) ids.push(store.insert({ ...item, category: row.category }, source).id)
        })
        batch.remember()
        const skippedInTrash = result.rows.filter(row => row.skip && row.match?.trashed).length
        return { imported: ids.length, duplicates: result.skipped,
          ...(skippedInTrash ? { skippedInTrash } : {}), ...(change.review ? { ids } : {}) }
      },
    }
  }
  if (change.command === 'export') {
    const range = period(change, store.today)
    const rows = store.list(range)
    const dates = [range.from === '1000-01-01' ? '' : 'from ' + range.from,
      range.to === '9999-12-31' ? '' : 'through ' + range.to].filter(Boolean).join(' ') || 'for all dates'
    return {
      summary: `Save ${rows.length} ${rows.length === 1 ? 'entry' : 'entries'} ${dates}, including notes, in a new CSV in the Money folder.`,
      snapshot: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
      apply() {
        const path = exportPath(home, range.from, range.to)
        save(path, asCsv(rows))
        return { path, exported: rows.length }
      },
    }
  }
  const plan = store.preview(change)
  const entry = reviewEntry(plan.after)
  const summary = change.command === 'edit' ? `Change ${reviewEntry(plan.before!)} → ${entry}.`
    : change.command === 'delete' ? `Move ${entry} to the trash.`
    : (change.command === 'add' ? 'Add ' : 'Restore ') + entry + '.'
  return { summary, apply: () => store.apply(change, plan) }
}

export function money(home: string, input: Purge): { purged: string }
export function money(home: string, input: List): Entry[]
export function money(home: string, input: { command: 'suggestions' }): Suggestions
export function money(home: string, input: Totals): ReturnType<typeof totals>
export function money(home: string, input: Change): Entry
export function money(home: string, input: { command: 'preview' } & Csv): Preview | Question
export function money(home: string, input: Import): Imported
export function money(home: string, input: { command: 'undoImport', ids: string[] }): { trashed: number }
export function money(home: string, input: Export): Exported
export function money(home: string, input: { command: 'propose', change: Write } & Origin): Request & { reused?: boolean }
export function money(home: string, input: { command: 'pending' }): Request[]
export function money(home: string, input: { command: 'approve', id: string }): Entry | Imported | Exported
export function money(home: string, input: { command: 'cancel', id: string }): { cancelled: string }
export function money(home: string, input: Input) {
  check(input)
  const today = localDay(now(home))
  if (input.command === 'suggestions') return readLedger(home, today, store => store?.suggestions())
  if (input.command === 'list' || input.command === 'totals') {
    const range = period(input, today)
    const rows = readLedger(home, today, store => store?.list(range, input.command === 'list' && input.trash) ?? [])
    return input.command === 'list' ? rows : totals(rows, input.by)
  }
  if (input.command === 'pending') return readLedger(home, today, store => store?.pending() ?? [])
  if (input.command === 'preview') {
    let batch: Batch
    try { batch = parseCsv(input, home) }
    catch (error) {
      if (error instanceof FormatQuestion) return error.details
      throw error
    }
    return readLedger(home, today, store => preview(batch, store?.sources() ?? []))
  }
  if (input.command === 'propose') {
    check(input.change)
    const spec = manifest.commands[input.change.command]
    if (!spec.tool || !spec.requiresApproval) throw new Error('Choose a Money change for approval.')
  }
  const change = input.command === 'propose' ? input.change : input
  const batch = change.command === 'import' ? parseCsv(change, home) : undefined
  return withLedger(home, today, store => {
    if (input.command === 'purge') return store.purge(input.id, input.version)
    if (input.command === 'undoImport') return store.undoImport(input.ids)
    if (input.command === 'cancel') {
      store.take(input.id)
      return { cancelled: input.id }
    }
    if (input.command === 'approve') {
      const request = store.take(input.id)
      const plan = prepare(home, store, request.change)
      if (request.summary !== plan.summary || request.snapshot !== plan.snapshot)
        throw new Error('The ledger changed. Cancel this request and review a new one.')
      return plan.apply()
    }
    if (input.command === 'propose') {
      // An approval tomorrow must still use the day the member saw.
      const change = input.change.command === 'add' ? { day: today, ...input.change }
        : input.change.command === 'export' ? { command: 'export' as const, ...period(input.change, today) } : input.change
      const plan = prepare(home, store, change, batch)
      return store.propose(change, plan.summary, plan.snapshot, input)
    }
    return prepare(home, store, input, batch).apply()
  }, input.command === 'purge')
}
