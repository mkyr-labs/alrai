import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { describe, describePreview, duplicates, FormatQuestion, manifest, money, type Change, type Csv, type Entry,
  type Exported, type Group, type Imported, type Period, type Question } from '../index.ts'

export const help = `alrai money add in|out AMOUNT CURRENCY [--day YYYY-MM-DD] [--kind income|spending|refund|transfer] [--status planned|done] [--category NAME] [--party NAME] [--note TEXT]
alrai money list [--trash] | totals [--by category|party]
alrai money import bank.csv [--date-order dmy|mdy|ymd] [--decimal dot|comma] [--currency CODE] [--positive in|out] [--refunds 5] [--transfers 8] [--keep 4,7] [--skip 3,6] [--confirm]
alrai money export [--year YYYY]
alrai money pending | approve ID | cancel ID
Periods for list, totals and export: --month YYYY-MM | --year YYYY | --from DAY --to DAY | --so-far (this month through today). Default: all dates.
alrai money edit ID --version N [--amount AMOUNT] [--currency CODE] [--direction in|out] [other add options]
alrai money delete ID --version N --confirm | restore ID --version N
alrai money purge ID --yes`

const totalsHelp = `alrai money totals [--month YYYY-MM | --year YYYY | --from DAY --to DAY | --so-far] [--by category|party]
Net is income minus spending, separately for each currency.
Dates include both ends. Use --so-far for this month through today. Omit dates for all entries.
Planned entries count only when you mark them done.
Refunds you receive lower spending. Refunds you pay lower income. Both count on the day of the refund.
Transfers between your own accounts never change totals.`

function ask({ needs, question, negativeOnly, examples }: Question) {
  if (needs === 'positive') {
    const hint = negativeOnly ? 'Use --positive in for negative purchases or --positive out for negative money in.'
      : 'Use --positive out for purchases or --positive in for money in.'
    return [question, ...(examples ?? []).map(row =>
      `${JSON.stringify(row.name)}  ${row.amount} ${row.currency.replace(/[^A-Za-z]/g, '')}`), hint].join('\n')
  }
  if (needs === 'currency') return question + ' Use --currency EUR or another three-letter code.'
  if (needs === 'columns') return question + ' Use --date-column NAME --amount-column NAME and optionally --description-column NAME --currency-column NAME.'
  return question + (needs === 'dateOrder'
    ? ' Choose --date-order dmy for day first or --date-order mdy for month first.'
    : ' Choose --decimal dot or --decimal comma.')
}

function line(item: Entry) {
  return `${item.trashed ? 'Moved to trash  ' : ''}${describe(item)}  ${item.id}  v${item.version}`
}

function output(result: Entry | Exported | Imported, json: boolean) {
  if (json) return JSON.stringify(result)
  if ('exported' in result) return `Saved ${result.exported} entries to ${result.path}`
  if ('imported' in result) {
    const count = result.skippedInTrash
    const trash = count ? ` ${count} matched ${count === 1 ? 'an entry' : 'entries'} in Trash.` : ''
    return `Imported ${result.imported}. Skipped ${duplicates(result.duplicates)}.` + trash
  }
  return line(result)
}

// Only the CLI takes a path. Tools receive CSV text and cannot open files on the member's computer.
function readCsv(home: string, file: string) {
  function checkPath(root: string, path: string) {
    const rel = relative(root, path)
    const inside = !isAbsolute(rel) && !rel.startsWith('..' + sep) && rel !== '..'
    if ((inside && rel.includes(sep) && !rel.startsWith('money' + sep)) || /[\\/]\.auth[\\/]/i.test(path) ||
        extname(path).toLowerCase() !== '.csv' || /^[\\/]{2}/.test(path))
      throw new Error('Choose a local CSV outside other Alrai folders.')
  }
  checkPath(home, resolve(file))
  if (!existsSync(file)) throw new Error('Cannot find that CSV file.')
  const path = realpathSync(file)
  checkPath(existsSync(home) ? realpathSync(home) : home, path)
  if (!statSync(path).isFile()) throw new Error('Choose a CSV file.')
  const bytes = readFileSync(path)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('Save the CSV as UTF-8 and try again.') }
}

export function runMoney(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return help
  if (command === 'totals' && rest.includes('--help')) return totalsHelp
  if (!Object.hasOwn(manifest.commands, command)) throw new Error(help)
  const spec = manifest.commands[command as keyof typeof manifest.commands]
  const options: Record<string, { type: string }> = spec.arguments
  const values: Record<string, unknown> = {}
  const positional: string[] = []
  let confirm = false
  let yes = false
  while (rest.length) {
    const arg = rest.shift()!
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    if (arg === '--yes' && command === 'purge' && !yes) { yes = true; continue }
    if (arg === '--confirm' && (command === 'delete' || command === 'import') && !confirm) { confirm = true; continue }
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
    if (key === 'csv' || !Object.hasOwn(options, key) || Object.hasOwn(values, key)) throw new Error('Check the option ' + arg + '.')
    const { type } = options[key]!
    if (type === 'boolean') { values[key] = true; continue }
    const value = rest.shift()
    if (value === undefined || value.startsWith('--')) throw new Error('Provide a value for ' + arg + '.')
    values[key] = type === 'integer' ? Number(value) : value
  }
  const names = command === 'add' ? ['direction', 'amount', 'currency'] : Object.hasOwn(options, 'csv') ? ['csv'] : Object.hasOwn(options, 'id') ? ['id'] : []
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
    case 'import': case 'preview': {
      const csv = { ...values, csv: readCsv(home, String(values.csv)) } as Csv
      if (confirm) {
        try { return output(money(home, { command: 'import', ...csv }), json) }
        catch (error) {
          if (error instanceof FormatQuestion) throw new Error(ask(error.details))
          throw error
        }
      }
      const result = money(home, { command: 'preview', ...csv })
      if (json) return JSON.stringify(result)
      if ('needs' in result) return ask(result)
      const example = result.rows.filter(row => row.skip).slice(0, 2).map(row => row.record).join(',')
      const nearby = result.rows.filter(row => row.duplicate && !row.skip).slice(0, 2).map(row => row.record).join(',')
      const hint = (example ? `\nTo include matches, use --keep ${example}.` : '') +
        (nearby ? `\nTo leave out other matches, use --skip ${nearby}.` : '') +
        (csv.keep || csv.skip ? '\nRepeat your choices when confirming.' : '')
      const pending = result.pending.length ? `\nEach undecided row needs --keep or --skip. Check ${result.pending.join(', ')}.` : ''
      const saved = [result.canChangeDateOrder && !csv.dateOrder && '--date-order ' + result.dateOrder,
        result.positive && !csv.positive && '--positive ' + result.positive].filter(Boolean).join(' ')
      return describePreview(result) + pending + hint + (saved ? '\nTo use these saved choices, include ' + saved + '.' : '') +
        '\nNothing saved. Check these rows, then repeat money import with --confirm.'
    }
    case 'export': return output(money(home, { command, ...range }), json)
    case 'pending': {
      const requests = money(home, { command })
      return json ? JSON.stringify(requests) : requests.map(r => r.id + '  ' + r.summary +
        (r.stale ? ' Out of date. ' + r.stale + ' Cancel this request.' : '')).join('\n') || 'No changes waiting.'
    }
    case 'approve': return output(money(home, { command, id: String(values.id) }), json)
    case 'cancel': {
      const result = money(home, { command, id: String(values.id) })
      return json ? JSON.stringify(result) : 'Cancelled.'
    }
    case 'purge': {
      if (!yes) throw new Error("Add --yes to delete forever. This can't be undone.")
      const result = money(home, { command, id: String(values.id), ...values })
      return json ? JSON.stringify(result) : 'Deleted for good.'
    }
    case 'delete':
      if (!confirm) throw new Error('Check the entry and add --confirm to move it to the trash.')
      break
    case 'add': case 'edit': case 'restore': break
    default: throw new Error(help)
  }
  return output(money(home, { command, ...values } as Change), json)
}
