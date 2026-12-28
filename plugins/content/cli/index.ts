import { parseArgs } from 'node:util'
import { describe } from '../content.ts'
import { content, type Format, type Piece, type Stage } from '../index.ts'

export const help = `alrai content idea "title" [--tag topic] | ideas [--tag topic]
alrai content develop ID --format post|short-video|long-video|thread --platform name
alrai content pieces [--stage stage] [--platform name]`

function line(piece: Piece) {
  return `${piece.id}  ${describe(piece)}  (v${piece.version})`
}

export function runContent(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return help
  const string = { type: 'string' } as const
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    tag: string, platform: string, format: string, stage: string, version: string,
  } })
  function check(count: number, ...flags: string[]) {
    if (positionals.length !== count || Object.keys(values).some(key => !flags.includes(key))) throw new Error(help)
  }
  const [arg = ''] = positionals
  const id = arg.replace(/^content:/, '')
  const version = values.version === undefined ? undefined : Number(values.version)
  const { platform, tag } = values
  let result: Piece
  switch (command) {
    case 'ideas':
    case 'pieces': {
      check(0, ...command === 'ideas' ? ['tag'] : ['platform', 'stage'])
      const rows = command === 'ideas' ? content(home, { command, tag })
        : content(home, { command, platform, stage: values.stage as Stage })
      return json ? JSON.stringify(rows) : rows.map(line).join('\n') || 'No ' + command + ' found.'
    }
    case 'idea':
      check(1, 'tag')
      result = content(home, { command, title: arg, tag })
      break
    case 'develop':
      check(1, 'format', 'platform', 'version')
      if (!values.format || !platform) throw new Error('Choose a --format and --platform for this piece.')
      result = content(home, { command, id, version, format: values.format as Format, platform })
      break
    default: throw new Error(help)
  }
  return json ? JSON.stringify(result) : line(result)
}
