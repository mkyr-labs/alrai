import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs'
import { dirname } from 'node:path'
import { address, pathIn, type Item } from '@alrai/kit'

export interface Turn {
  id: string
  session: string
  at: string
  user: string
  answer: string
  notice?: string
  links: string[]
}

function file(session: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(session) || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(session)) {
    throw new Error('Use a short session name with lower-case letters, numbers, hyphens or underscores.')
  }
  return 'chat/' + session + '.jsonl'
}

export function turns(home: string, session: string, warn = console.warn): Turn[] {
  const path = pathIn(home, file(session))
  if (!existsSync(path)) return []
  const result: Turn[] = []
  for (const [i, line] of readFileSync(path, 'utf8').split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    try {
      const t = JSON.parse(line)
      if (typeof t.user !== 'string' || typeof t.answer !== 'string' || !Array.isArray(t.links) ||
        typeof t.at !== 'string' || !Number.isFinite(Date.parse(t.at)) ||
        !t.links.every((v: unknown) => typeof v === 'string' && address(v))) throw new Error()
      result.push(t)
    } catch {
      warn(`Skipped incomplete or invalid line ${i + 1} of ${file(session)}.`)
    }
  }
  return result
}

export function append(home: string, turn: Turn) {
  const path = pathIn(home, file(turn.session))
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'a+')
  try {
    const size = fstatSync(fd).size
    const last = Buffer.alloc(1)
    if (size) readSync(fd, last, 0, 1, size - 1)
    const separator = size && last[0] !== 10 ? '\n' : ''
    appendFileSync(fd, separator + JSON.stringify(turn) + '\n', { flush: true })
  } finally {
    closeSync(fd)
  }
}

function chatTitle(message: string) {
  const text = message.replace(/\s+/g, ' ').trim()
  if (text.length <= 80) return text
  const start = text.slice(0, 80)
  const space = start.lastIndexOf(' ')
  return (space > 0 ? start.slice(0, space) : Array.from(start).slice(0, 79).join('')) + '…'
}

export function sessions(home: string, warn = console.warn): (Item & { last: Turn })[] {
  const dir = pathIn(home, 'chat')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
    .flatMap(entry => {
      const session = entry.name.slice(0, -6)
      let log: Turn[]
      try {
        log = turns(home, session, warn)
      } catch {
        warn('Skipped chat/' + entry.name + '. Check its filename and read permissions.')
        return []
      }
      if (!log.length) return []
      return {
        address: 'chat:' + session, title: chatTitle(log[0]!.user) || session, file: file(session), last: log.at(-1)!,
        text: log.map(t => [t.at, t.user, t.answer].join('\n')).join('\n'),
        links: [...new Set(log.flatMap(t => t.links))]
      }
    })
}
