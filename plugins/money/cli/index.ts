import { manifest, money, type Change, type Entry, type Group, type Period } from '../index.ts'
import { decimal } from '../engine/ledger.ts'

export const help = `alrai money add in|out AMOUNT CURRENCY [--day YYYY-MM-DD] [--kind income|spending|refund|transfer] [--status planned|done] [--category NAME] [--party NAME] [--note TEXT]
alrai money list [--trash] | totals [--by category|party]
Periods for list and totals: --month YYYY-MM | --year YYYY | --from DAY --to DAY | --so-far (this month through today). Default: all dates.
alrai money edit ID --version N [--amount AMOUNT] [--currency CODE] [--direction in|out] [other add options]
alrai money delete ID --version N --confirm | restore ID --version N`

function line(item: Entry) {
  return [item.day, item.direction, decimal(item.amountMinor, item.currency), item.currency, item.kind,
    item.status, item.category, item.party, item.note, item.id, 'v' + item.version].filter(Boolean).join('  ')
}

export function runMoney(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return help
  if (!Object.hasOwn(manifest.commands, command)) throw new Error(help)
  const spec = manifest.commands[command as keyof typeof manifest.commands]
  const options: Record<string, { type: string }> = spec.arguments
  const values: Record<string, unknown> = {}
  const positional: string[] = []
  let confirm = false
  while (rest.length) {
    const arg = rest.shift()!
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    if (arg === '--confirm' && command === 'delete' && !confirm) { confirm = true; continue }
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
    if (!Object.hasOwn(options, key) || Object.hasOwn(values, key)) throw new Error('Check the option ' + arg + '.')
    const { type } = options[key]!
    if (type === 'boolean') { values[key] = true; continue }
    const value = rest.shift()
    if (value === undefined || value.startsWith('--')) throw new Error('Provide a value for ' + arg + '.')
    values[key] = type === 'integer' ? Number(value) : value
  }
  const names = command === 'add' ? ['direction', 'amount', 'currency'] : Object.hasOwn(options, 'id') ? ['id'] : []
  if (positional.length !== names.length) throw new Error(help)
  names.forEach((name, i) => {
    if (Object.hasOwn(values, name)) throw new Error('Provide ' + name + ' only once.')
    values[name] = name === 'id' ? positional[i]!.replace(/^money:/, '') : positional[i]
  })
  const range = values as Period
  switch (command) {
    case 'list': {
      const rows = money(home, { command, ...range })
      return json ? JSON.stringify(rows) : rows.map(line).join('\n') || 'No entries.'
    }
    case 'totals': {
      const by = values.by as Group | undefined
      const rows = money(home, { command, ...range })
      return json ? JSON.stringify(rows) : rows.map(row =>
        (by ? ((row[by] || '(none)') + '  ') : '') +
        `${row.currency}  Income ${row.income}  Spending ${row.spending}  Net ${row.net}`
      ).join('\n') || 'No completed income, spending or refunds.'
    }
    case 'delete':
      if (!confirm) throw new Error('Check the entry and add --confirm to move it to the trash.')
      break
    case 'add': case 'edit': case 'restore': break
    default: throw new Error(help)
  }
  const row = money(home, { command, ...values } as Change)
  return json ? JSON.stringify(row) : (row.trashed ? 'Moved to trash  ' : '') + line(row)
}
