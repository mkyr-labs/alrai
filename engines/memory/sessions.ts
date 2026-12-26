import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathIn, type Item } from '@alrai/kit'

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

export function turns(home: string, session: string): Turn[] {
  const path = pathIn(home, file(session))
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map((line, i) => {
    try {
      const t = JSON.parse(line)
      if (typeof t.user === 'string' && typeof t.answer === 'string' && Array.isArray(t.links)) return t
    } catch { /* report the location, never the private content */ }
    throw new Error(`Check line ${i+1} of ${file(session)}.`)
  })
}

export function append(home: string, turn: Turn) {
  const path = pathIn(home, file(turn.session))
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, JSON.stringify(turn) + '\n', { flush: true })
}

export function sessions(home: string): Item[] {
  const dir = pathIn(home, 'chat')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map(entry => {
      const session = entry.name.slice(0, -6)
      const log = turns(home, session)
      return {
        address: 'chat:' + session, title: log[0]?.user.slice(0, 80) || session, file: file(session),
        text: log.map(t => [t.at, t.user, t.answer].join('\n')).join('\n'),
        links: [...new Set(log.flatMap(t => t.links))]
      }
    })
}
