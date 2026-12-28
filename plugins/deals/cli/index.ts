import { localDay } from '@alrai/kit'
import { deadlines } from '../engine/fields.ts'
import {
  amount, cliCommand, deals, manifest, type ClientDetail, type ClientRow, type Deal, type DealRow,
  type Entry, type Group, type Input, type Interaction, type Request,
} from '../index.ts'

export const help = `alrai deals client-add "name" [--kind person|company] [--email address] [--phone number] [--notes "text"] [--follow-up DATE]
alrai deals clients ["name"] | client ID | client-edit ID [--name "name"] [contact options]
alrai deals contact CLIENT email|phone
alrai deals add "title" --client ID [--value 1500.00 --currency USD] [--stage lead] [--deliver-by DATE] [--payment-due DATE] [--follow-up DATE]
alrai deals propose "title" --client "full name or ID" [same options as add]
Approval adds a new client or restores a single match from Trash with the deal.
alrai deals pipeline | move ID lead|talking|agreed|delivering|delivered|paid|lost
alrai deals edit ID [--title "title"] [--value amount --currency code] [date options]
alrai deals log CLIENT "note" | log-edit ID "note" | follow-up ID DATE|clear [--note "text"] | due
alrai deals delete DEAL-OR-LOG --confirm | client-delete ID --confirm | trash | restore ID
alrai deals purge ID --yes
alrai deals export | overview [CLIENT] [--query text] [--view open|due|paid|lost|all] | pending | approve ID | cancel ID
Use YYYY-MM-DD or clear for dates. Add --version NUMBER to check an edit against a previous read.`

type Command = Exclude<Input['command'], 'propose' | 'undo-follow-up' | 'undo-move' | 'directory' | 'purge'>
const positions: Record<Command, string[]> = {
  'client-add': ['name'], 'client-edit': ['id'], 'client-delete': ['id'], clients: ['query'], client: ['id'],
  contact: ['id', 'field'],
  add: ['title'], edit: ['id'], move: ['id', 'stage'], 'follow-up': ['id', 'day'], log: ['client', 'note'],
  'log-edit': ['id', 'note'],
  pipeline: [], due: [], overview: ['client'], delete: ['id'], trash: [], restore: ['id'], export: [],
  pending: [], approve: ['id'], cancel: ['id'],
}

function parse(command: string, args: string[]): Input {
  if (!Object.hasOwn(positions, command)) throw new Error(help)
  const name = command as Command
  const keys = positions[name]
  const spec = manifest.commands[name]
  const flags = new Map(Object.keys(spec.arguments).filter(key => !keys.includes(key))
    .map(key => ['--' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), key]))
  const fields: Record<string, string | number> = {}
  let index = 0
  if (name === 'delete' || name === 'client-delete') {
    const confirm = args.indexOf('--confirm')
    if (confirm < 0) throw new Error('Check the record and add --confirm to move it to the trash.')
    args.splice(confirm, 1)
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const flag = arg.startsWith('--')
    const key = flag ? flags.get(arg) : keys[index++]
    const value = flag ? args[++i] : arg
    if (!key || Object.hasOwn(fields, key) || value === undefined || value.startsWith('--')) throw new Error(help)
    if (key === 'version' && !/^[1-9]\d*$/.test(value)) throw new Error('Give the version number from the last read.')
    const clear = value === 'clear' && ['day', 'deliverBy', 'paymentDue', 'followUp'].includes(key)
    fields[key] = key === 'version' ? Number(value) : clear ? '' : value
  }
  if (spec.required.some(key => key !== 'version' && !Object.hasOwn(fields, key))) throw new Error(help)
  return { command: name, ...fields } as Input
}

function clientLine(c: ClientRow) {
  return [c.name, c.kind, c.followUp && 'Follow up ' + c.followUp, c.id].filter(Boolean).join('  ')
}

function dealLine(d: Deal | DealRow) {
  return [d.title, 'clientName' in d && d.clientName, amount(d), d.stage, d.deliverBy && 'Deliver by ' + d.deliverBy,
    d.paymentDue && 'Payment due ' + d.paymentDue, d.followUp && 'Follow up ' + d.followUp, d.id].filter(Boolean).join('  ')
}

function noteLine(note: Interaction) {
  return [localDay(note.createdAt), note.note, note.id].join('  ')
}

function line(row: Entry) {
  return ('name' in row ? clientLine(row) : 'title' in row ? dealLine(row) : noteLine(row))
}

function detail(c: ClientDetail) {
  return [clientLine(c), c.email, c.phone, c.notes, 'Deals', ...c.deals.map(dealLine),
    !c.deals.length && 'No deals yet.', 'Timeline', ...c.timeline.map(noteLine),
    !c.timeline.length && 'No interactions yet.'].filter(Boolean).join('\n')
}

function groupLines(groups: Group[]) {
  return groups.filter(g => g.deals.length).map(g =>
    [g.stage + '  ' + g.totals.map(amount).join(' · '), ...g.deals.map(d => '  ' + dealLine(d))].join('\n')
  ).join('\n') || 'No deals yet.'
}

export function runDeals(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return json ? JSON.stringify({ help }) : help
  if (command === 'propose') {
    const change = parse('add', rest[0] === 'add' && rest[1] && !rest[1].startsWith('--') ? rest.slice(1) : rest)
    if (change.command !== 'add') throw new Error(help)
    const request = deals(home, { command, change })
    if (json) return JSON.stringify(request)
    return (request.reused ? 'Already waiting for approval  ' : 'Waiting for approval  ') +
      request.id + '\nReview with alrai deals pending.'
  }
  if (command === 'purge') {
    if (!rest.includes('--yes')) throw new Error("Add --yes to delete forever. This can't be undone.")
    const [key] = rest.filter(arg => arg !== '--yes')
    if (!key || key.startsWith('--') || rest.length !== 2) throw new Error(help)
    const result = cliCommand(home, { command, id: key.replace(/^deals:/, '') })
    return json ? JSON.stringify(result) : 'Deleted for good.'
  }
  const result = cliCommand(home, parse(command, rest))
  if (json) return JSON.stringify(result)
  if (Array.isArray(result)) {
    if (command === 'clients') return (result as ClientRow[]).map(clientLine).join('\n') || 'No clients found.'
    if (command === 'pipeline') return groupLines(result as Group[])
    if (command === 'pending') return (result as Request[]).map(r =>
      r.id + '  ' + r.summary + (r.stale ? '  Out of date: ' + r.stale : '')).join('\n') || 'No changes waiting.'
    return (result as Entry[]).map(line).join('\n') || 'The trash is empty.'
  }
  if (command === 'client') return detail(result as ClientDetail)
  if ('pipeline' in result && result.pipeline) {
    const groups = result.pipeline.filter(g => g.deals.length)
    const due = new Set(result.due)
    const { remaining } = result
    return ['Today  ' + result.today, 'Due  ' + result.dueCount,
      ...result.clients.filter(c => due.has(c.id)).map(clientLine),
      ...groups.flatMap(g => [g.stage + '  ' + g.totals.map(t => t.amount).join(' · '),
        ...g.deals.map(d => '  ' + [d.title, d.clientName, d.amount, due.has(d.id) &&
          deadlines(d).filter(item => item.day <= result.today).map(item => item.label + ' ' + item.day).join(' · ')]
          .filter(Boolean).join('  '))]),
      !groups.length && 'No matching deals.',
      remaining.deals > 0 && remaining.deals + ' more deals.',
      remaining.clients > 0 && remaining.clients + ' more clients.',
      remaining.totals > 0 && remaining.totals + ' more currency totals.'].filter(Boolean).join('\n')
  }
  if ('deals' in result && result.deals) return [
    ...result.deals.map(d => ({ day: deadlines(d)[0]!.day, line: dealLine(d) })),
    ...result.clients.map(c => ({ day: c.followUp, line: clientLine(c) })),
  ].sort((a,b) => a.day.localeCompare(b.day)).map(d =>
    (d.day < result.today ? 'Overdue  ' : 'Today  ') + d.line).join('\n') || 'Nothing due.'
  if ('file' in result) return result.message
  if ('cancelled' in result) return 'Cancelled.'
  if ('version' in result) return (result.deletedAt ? 'Moved to trash  ' : '') + line(result)
  if ('email' in result) return result.email || 'No email address saved.'
  if ('phone' in result) return result.phone || 'No phone number saved.'
  return JSON.stringify(result)
}
