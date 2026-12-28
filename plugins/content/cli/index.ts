import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { describe } from '../content.ts'
import { readDraft } from '../engine/store.ts'
import { content, type ChangeResult, type Format, type Piece, type Stage } from '../index.ts'

export const help = `alrai content idea "title" [--tag topic] | ideas [--tag topic]
alrai content edit ID [--title "new title"] [--tag topic] [--format format] [--platform name] [--version NUMBER]
alrai content develop ID --format post|short-video|long-video|thread --platform name
alrai content copy ID --platform name [--version SCRIPT_VERSION]
alrai content pieces [--stage stage] [--platform name]
alrai content script ID [--json]
alrai content script-write ID --file draft.md [--version SCRIPT_VERSION]
alrai content stage ID scripting|ready
alrai content schedule ID YYYY-MM-DD [--platform name]
alrai content posted ID --link https://... [--day YYYY-MM-DD]
alrai content calendar [--week|--month] [--day YYYY-MM-DD] [--platform name]
alrai content delete ID --confirm | trash | restore ID
alrai content purge ID --yes
alrai content pending | approve ID | cancel ID
Use --version NUMBER to check an idea or piece. For a script replacement, use the version from script ID --json.`

function line(piece: Piece) {
  return `${piece.id}  ${describe(piece)}  (v${piece.version})`
}

// File import is local to the command line. Tools only accept Markdown text.
function draft(home: string, file: string) {
  const error = 'Choose a Markdown file outside other plugins’ data folders.'
  const path = resolve(file)
  if (!/\.md$/i.test(path)) throw new Error(error)
  let source: string
  try {
    source = realpathSync(path)
    const rel = relative(realpathSync(home), source)
    const otherFolder = rel.includes(sep) && !rel.startsWith('..' + sep) && !isAbsolute(rel) && !rel.startsWith('content' + sep)
    if (otherFolder || !/\.md$/i.test(source) || !statSync(source).isFile())
      throw new Error(error)
  } catch {
    throw new Error('Could not open the draft. ' + error)
  }
  return readDraft(source)
}

export function runContent(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return help
  const string = { type: 'string' } as const
  const flag = { type: 'boolean' } as const
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    title: string, tag: string, platform: string, format: string, stage: string, version: string, file: string, link: string,
    day: string, week: flag, month: flag, confirm: flag, yes: flag,
  } })
  function check(count: number, ...flags: string[]) {
    if (positionals.length !== count || Object.keys(values).some(key => !flags.includes(key))) throw new Error(help)
  }
  const [arg = '', value = ''] = positionals
  const id = arg.replace(/^content:/, '')
  const version = values.version === undefined ? undefined : Number(values.version)
  const { platform, tag } = values
  let result: ChangeResult
  switch (command) {
    case 'ideas':
    case 'pieces':
    case 'trash': {
      if (command === 'ideas') check(0, 'tag')
      if (command === 'pieces') check(0, 'platform', 'stage')
      if (command === 'trash') check(0)
      const rows = command === 'ideas' ? content(home, { command, tag })
        : command === 'trash' ? content(home, { command })
        : content(home, { command, platform, stage: values.stage as Exclude<Stage, 'idea'> })
      return json ? JSON.stringify(rows) : rows.map(line).join('\n') ||
        (command === 'trash' ? 'Trash is empty.' : 'No ' + command + ' found.')
    }
    case 'idea':
      check(1, 'tag')
      result = content(home, { command, title: arg, tag })
      break
    case 'edit':
      check(1, 'title', 'tag', 'format', 'platform', 'version')
      result = content(home, { command, id, version, title: values.title, tag, format: values.format as Format | undefined, platform })
      break
    case 'develop':
      check(1, 'format', 'platform', 'version')
      if (!values.format || !platform) throw new Error('Choose a --format and --platform for this piece.')
      result = content(home, { command, id, version, format: values.format as Format, platform })
      break
    case 'copy':
      check(1, 'platform', 'version')
      if (!platform) throw new Error('Choose a --platform for the copy.')
      result = content(home, { command, id, platform, version: values.version ?? content(home, { command: 'script', id }).version })
      break
    case 'script': {
      check(1)
      const script = content(home, { command, id })
      return json ? JSON.stringify(script) : script.text
    }
    case 'script-write': {
      check(1, 'file', 'version')
      if (!values.file) throw new Error('Provide a Markdown draft with --file draft.md.')
      const current = content(home, { command: 'script', id })
      if (current.text && !values.version)
        throw new Error(`Read the script with alrai content script ${id} --json and pass its --version to replace it.`)
      const text = draft(home, values.file)
      result = content(home, { command, id, version: values.version ?? current.version, text })
      break
    }
    case 'stage':
      check(2, 'version')
      result = content(home, { command, id, version, stage: value as 'ready' | 'scripting' })
      break
    case 'schedule':
      check(2, 'platform', 'version')
      result = content(home, { command, id, version, day: value, platform })
      break
    case 'posted':
      check(1, 'link', 'day', 'version')
      result = content(home, { command, id, version, link: values.link, day: values.day })
      break
    case 'calendar': {
      check(0, 'week', 'month', 'day', 'platform')
      if (values.week && values.month) throw new Error('Choose either --week or --month.')
      const view = content(home, { command, period: values.month ? 'month' : 'week', day: values.day, platform })
      if (json) return JSON.stringify(view)
      const lines = view.pieces.map(p => [p.day, p.platform, p.stage, p.title, p.link, p.id].filter(Boolean).join('  '))
      return view.from + ' to ' + view.to + '\n' + (lines.join('\n') || 'No planned or posted pieces.')
    }
    case 'purge': {
      check(1, 'yes')
      if (!values.yes) throw new Error("Add --yes to delete forever. This can't be undone.")
      const removed = content(home, { command, id })
      return json ? JSON.stringify(removed) : 'Deleted for good.'
    }
    case 'delete':
    case 'restore':
      if (command === 'delete' && !values.confirm) throw new Error('Add --confirm to move this item to the trash.')
      check(1, 'version', ...(command === 'delete' ? ['confirm'] : []))
      result = content(home, { command, id, version })
      break
    case 'pending': {
      check(0)
      const rows = content(home, { command })
      return json ? JSON.stringify(rows) : rows.map(r => r.id + '  ' + r.summary +
        (r.stale ? '\nOut of date: ' + r.stale + ' Cancel this request.' : '')).join('\n') || 'No changes waiting.'
    }
    case 'approve':
      check(1)
      result = content(home, { command, id })
      break
    case 'cancel': {
      check(1)
      const cancelled = content(home, { command, id })
      return json ? JSON.stringify(cancelled) : 'Cancelled.'
    }
    default: throw new Error(help)
  }
  if (json) return JSON.stringify(result)
  if (result.deletedAt) return 'Moved to trash. Restore with alrai content restore ' + result.id
  if (result.previousScriptPath) return 'Script saved. Previous draft kept at ' + result.previousScriptPath + '\n' + line(result)
  return (command === 'script-write' ? 'Script saved. ' : '') + line(result)
}
