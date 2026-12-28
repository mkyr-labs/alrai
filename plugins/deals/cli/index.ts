import { deals, manifest, type Input } from '../index.ts'

export const help = `alrai deals client-add "name" [--kind person|company] [--email address] [--phone number] [--notes "text"]
alrai deals clients ["name"] | client ID`

const positions: Record<Input['command'], string[]> = {
  'client-add': ['name'], clients: ['query'], client: ['id'],
}

function parse(command: string, args: string[]): Input {
  if (!Object.hasOwn(positions, command)) throw new Error(help)
  const name = command as Input['command']
  const keys = positions[name]
  const spec = manifest.commands[name]
  const flags = new Map(Object.keys(spec.arguments).filter(key => !keys.includes(key))
    .map(key => ['--' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), key]))
  const fields: Record<string, string> = {}
  let index = 0
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const flag = arg.startsWith('--')
    const key = flag ? flags.get(arg) : keys[index++]
    const value = flag ? args[++i] : arg
    if (!key || Object.hasOwn(fields, key) || value === undefined || value.startsWith('--')) throw new Error(help)
    fields[key] = value
  }
  if (spec.required.some(key => !Object.hasOwn(fields, key))) throw new Error(help)
  return { command: name, ...fields } as Input
}

export function runDeals(home: string, args: string[], json: boolean) {
  const [command, ...rest] = args
  if (!command || command === '--help' || command === 'help') return json ? JSON.stringify({ help }) : help
  const result = deals(home, parse(command, rest))
  if (json) return JSON.stringify(result)
  if (Array.isArray(result)) return result.map(c => [c.name, c.kind, c.id].filter(Boolean).join('  ')).join('\n') || 'No clients found.'
  return [result.name, result.kind, result.id, result.email, result.phone, result.notes].filter(Boolean).join('  ')
}
