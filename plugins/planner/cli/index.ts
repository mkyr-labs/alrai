import { describe } from '../calendar.ts'
import { planner, type Add, type Entry } from '../index.ts'

export const help = `alrai planner today | list YYYY-MM-DD [through] | search "words"
alrai planner add "title" YYYY-MM-DD [HH:MM] [--todo] [--minutes 60] [--repeat daily|weekly|monthly] [--reminder 15] [--detail "place"]
alrai planner move ID YYYY-MM-DD [HH:MM] [--on occurrence-date]
alrai planner done ID [--on occurrence-date] [--undo]
alrai planner edit ID "new title" | delete ID --confirm [--on occurrence-date] [--series]
alrai planner pending | approve ID | cancel ID`

function line(item: Entry) {
  return [item.day, item.time, item.kind === 'todo' ? item.done ? '[x]' : '[ ]' : '', item.title, item.detail, item.id]
    .filter(Boolean).join('  ')
}

export function runPlanner(home: string, args: string[], json: boolean) {
  const [command, arg = '', day, time, ...extra] = args
  if (!command || command === '--help' || command === 'help') return help
  if (command === 'pending') {
    const rows = planner(home, { command })
    return json ? JSON.stringify(rows) : rows.map(r => {
      const summary = [r.before, r.after].map(item => item && describe(item)).filter(Boolean).join(' → ')
      return [r.id, r.change.command, summary].join('  ')
    }).join('\n') || 'No changes waiting.'
  }
  if (command === 'today' || command === 'list' || command === 'search') {
    const rows = command === 'today' ? planner(home, { command })
      : command === 'search' ? planner(home, { command, query: arg })
      : planner(home, { command, from: arg, to: day })
    return json ? JSON.stringify(rows) : rows.map(line).join('\n') || 'Nothing planned.'
  }
  const rest = args.slice(2)
  function option(flag: string) {
    const i = rest.indexOf(flag)
    if (i < 0) return
    const value = rest[i + 1]
    if (!value || value.startsWith('--')) throw new Error('Provide a value for ' + flag)
    rest.splice(i, 2)
    return value
  }
  function has(flag: string) {
    const i = rest.indexOf(flag)
    if (i < 0) return false
    rest.splice(i, 1)
    return true
  }
  function check() { if (!arg || rest.length) throw new Error(help) }
  const id = arg.replace(/^planner:/, '')
  let result: Entry | undefined
  switch (command) {
    case 'add': {
      const fields: Add = { title: arg, day: rest.shift() ?? '', kind: has('--todo') ? 'todo' : undefined,
        minutes: Number(option('--minutes') ?? 60), detail: option('--detail'),
        repeat: option('--repeat') as Add['repeat'] }
      const lead = option('--reminder')
      if (lead !== undefined) fields.reminder = Number(lead)
      fields.time = rest.shift()
      check()
      result = planner(home, { command, fields })
      break
    }
    case 'move': {
      const occurrence = option('--on')
      const day = rest.shift() ?? ''
      const time = rest.shift()
      check()
      result = planner(home, { command, id, occurrence, day, time })
      break
    }
    case 'edit':
      if (!day || time || extra.length) throw new Error(help)
      result = planner(home, { command, id, fields: { title: day } })
      break
    case 'done': {
      const occurrence = option('--on')
      const done = !has('--undo')
      check()
      result = planner(home, { command, id, occurrence, done })
      break
    }
    case 'delete': {
      if (!has('--confirm')) throw new Error('Check the item and add --confirm to delete it.')
      const occurrence = option('--on')
      const series = has('--series')
      check()
      result = planner(home, { command, id, occurrence, series })
      break
    }
    case 'approve':
    case 'cancel':
      check()
      result = planner(home, { command, id })
      break
    default: throw new Error(help)
  }
  return json ? JSON.stringify(result ?? { cancelled: id }) :
    result ? (command === 'delete' ? 'Deleted ' : '') + line(result) : 'Cancelled.'
}
