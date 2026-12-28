import { parseArgs, type ParseArgsConfig } from 'node:util'
import { localDay } from '@alrai/kit'
import { notes, type Note, type Summary } from '../index.ts'

export const help = `alrai notes add "title" [--text "Markdown"] [--tag "tag" ...]
alrai notes list | search "words" [--tag "tag"] [--pinned] [--archived] [--trash]
alrai notes read ID [--trash]
alrai notes edit ID --version VERSION [--title "title"] [--text "full text"]
alrai notes append ID "text" --version VERSION
alrai notes tag ID "tag" [--remove] | pin ID [--undo] | archive ID [--undo]
alrai notes delete ID --confirm | restore ID
alrai notes purge ID --yes
alrai notes pending | approve ID | cancel ID`

function line(note: Note | Summary) {
  return [note.created && localDay(note.created), note.title, note.pinned && '[pinned]', note.archived && '[archived]',
    note.trash && '[trash]', ...note.tags.map(t => '#' + t), note.id, 'v ' + note.version,
    'preview' in note && note.preview, note.problem].filter(Boolean).join('  ')
}

const string = { type: 'string' } as const
const flag = { type: 'boolean' } as const

export function runNotes(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return help
  // Markdown bullets are positional text, even when options follow them.
  const flags: string[] = []
  const positionals: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--') {
      positionals.push(...rest.slice(i + 1))
      break
    }
    if (['--text', '--title', '--tag', '--version'].includes(arg)) {
      if (i + 1 === rest.length) throw new Error('Provide a value for ' + arg + '.')
      flags.push(arg + '=' + rest[++i])
    } else if (arg.startsWith('-') && arg !== '-' && !arg.startsWith('- ')) flags.push(arg)
    else positionals.push(arg)
  }
  function parse<T extends NonNullable<ParseArgsConfig['options']>>(options: T, count: number) {
    const { values } = parseArgs({ args: flags, options })
    if (positionals.length !== count) throw new Error(help)
    const [arg = '', second = ''] = positionals
    return { values, arg, second, id: arg.replace(/^notes:/, '') }
  }
  function output(note: Note) {
    if (json) return JSON.stringify(note)
    if (command === 'read') return line(note) + '\n' + note.text
    return (command === 'delete' ? 'Moved to trash. ' : command === 'restore' ? 'Restored. ' : '') + line(note)
  }
  switch (command) {
    case 'list':
    case 'search': {
      const { values, arg } = parse({ tag: string, pinned: flag, archived: flag, trash: flag }, command === 'list' ? 0 : 1)
      const rows = command === 'list' ? notes(home, { command, ...values }) : notes(home, { command, query: arg, ...values })
      return json ? JSON.stringify(rows) : rows.map(line).join('\n') || 'No notes found.'
    }
    case 'read': {
      const { id, values } = parse({ trash: flag }, 1)
      return output(notes(home, { command, id, ...values }))
    }
    case 'add': {
      const { arg, values } = parse({ tag: { ...string, multiple: true } as const, text: string }, 1)
      return output(notes(home, { command, title: arg, tags: values.tag, text: values.text }))
    }
    case 'edit': {
      const { id, values } = parse({ version: string, title: string, text: string }, 1)
      return output(notes(home, { command, id, ...values, version: values.version ?? '' }))
    }
    case 'append': {
      const { id, values, second } = parse({ version: string, text: string }, flags.some(arg => arg.startsWith('--text=')) ? 1 : 2)
      return output(notes(home, { command, id, version: values.version ?? '', text: values.text ?? second }))
    }
    case 'tag': {
      const { id, values, second } = parse({ version: string, remove: flag }, 2)
      return output(notes(home, { command, id, tag: second, ...values }))
    }
    case 'pin':
    case 'archive': {
      const { id, values } = parse({ version: string, undo: flag }, 1)
      return output(command === 'pin' ? notes(home, { command, id, pinned: !values.undo, version: values.version })
        : notes(home, { command, id, archived: !values.undo, version: values.version }))
    }
    case 'delete': {
      const { id, values } = parse({ confirm: flag, version: string }, 1)
      if (!values.confirm) throw new Error('Check the note and add --confirm to move it to the trash.')
      return output(notes(home, { command, id, version: values.version }))
    }
    case 'purge': {
      const { id, values } = parse({ yes: flag }, 1)
      if (!values.yes) throw new Error("Add --yes to delete forever. This can't be undone.")
      const result = notes(home, { command, id })
      return json ? JSON.stringify(result) : 'Deleted for good.'
    }
    case 'restore': {
      const { id, values } = parse({ version: string }, 1)
      return output(notes(home, { command, id, version: values.version }))
    }
    case 'pending': {
      parse({}, 0)
      const rows = notes(home, { command })
      return json ? JSON.stringify(rows) : rows.map(r =>
        r.id + '  ' + r.summary + (r.stale ? '\nOut of date. ' + r.stale + ' Cancel it and ask again.' : '')
      ).join('\n') || 'No changes waiting.'
    }
    case 'approve':
    case 'cancel': {
      const { id } = parse({}, 1)
      if (command === 'approve') return output(notes(home, { command, id }))
      const result = notes(home, { command, id })
      return json ? JSON.stringify(result) : 'Cancelled.'
    }
    default: throw new Error(help)
  }
}
