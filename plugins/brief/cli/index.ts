import { brief, type Page, type Settings } from '../index.ts'
import { labels } from '../engine/page.ts'

export const help = `alrai brief today | show YYYY-MM-DD | history
alrai brief settings [--time 07:30] [--sections today,todos,approvals,learned] [--version N]
alrai brief pending | approve ID | cancel ID`

function configure(home: string, args: string[]) {
  const options = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!, value = args[i + 1]
    if (!['--time', '--sections', '--version'].includes(key) || options.has(key) || !value || value.startsWith('--'))
      throw new Error(help)
    options.set(key, value)
  }
  const version = options.get('--version')
  if (version !== undefined && !/^\d+$/.test(version)) throw new Error('Use the version number from alrai brief settings --json.')
  return brief(home, {
    command: 'configure', version: version === undefined ? brief(home, { command: 'settings' }).version : Number(version),
    time: options.get('--time'), sections: options.get('--sections')?.split(',').map(s => s.trim()),
  })
}

function describe(result: Page | Settings) {
  return 'markdown' in result ? result.markdown.trimEnd()
    : `Preferred time ${result.time}\nSections · ${result.sections.map(s => labels[s]).join(', ')}`
}

export function runBrief(home: string, args: string[], json: boolean) {
  const [command, arg] = args
  if (!command || command === '--help' || command === 'help') return help
  if (command !== 'settings' && args.length > 2) throw new Error(help)
  if (command === 'show') {
    if (!arg) throw new Error('Choose a date, like alrai brief show 2026-12-27.')
    const page = brief(home, { command, day: arg })
    return json ? JSON.stringify(page) : page ? describe(page) : 'No brief saved for ' + arg + '.'
  }
  if (command === 'settings') {
    const result = args.length === 1 ? brief(home, { command }) : configure(home, args.slice(1))
    return json ? JSON.stringify(result) : describe(result)
  }
  if (command === 'approve' || command === 'cancel') {
    if (!arg) throw new Error('Choose a request from alrai brief pending.')
    if (command === 'cancel') {
      const result = brief(home, { command, id: arg })
      return json ? JSON.stringify(result) : 'Cancelled.'
    }
    const result = brief(home, { command, id: arg })
    return json ? JSON.stringify(result) : describe(result)
  }
  if (arg !== undefined) throw new Error(help)
  switch (command) {
    case 'today': {
      const result = brief(home, { command })
      return json ? JSON.stringify(result) : describe(result)
    }
    case 'history': {
      const rows = brief(home, { command })
      return json ? JSON.stringify(rows) : rows.map(row => row.day).join('\n') || 'No saved briefs yet.'
    }
    case 'pending': {
      const rows = brief(home, { command })
      return json ? JSON.stringify(rows) : rows.map(row => row.id + '  ' + row.summary).join('\n') || 'No changes waiting.'
    }
    default: throw new Error(help)
  }
}
