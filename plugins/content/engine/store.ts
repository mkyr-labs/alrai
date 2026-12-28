import { existsSync } from 'node:fs'
import { database, id, pathIn, save, transaction } from '@alrai/kit'
import type { Change, Piece, Stage } from '../content.ts'

export function withContent<T>(home: string, run: (store: Store) => T) {
  const db = database(home, 'content/content.sqlite')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS pieces(
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, title TEXT NOT NULL, tag TEXT NOT NULL,
      format TEXT, platform TEXT, stage TEXT NOT NULL, plannedDay TEXT, postedDay TEXT,
      link TEXT, scriptPath TEXT, deletedAt TEXT);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, proposal TEXT NOT NULL);`)
    return transaction(db, () => run(new Store(db, home)))
  } finally { db.close() }
}

function label(value: string, field: string, limit = 50) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit || /[\p{Cc}]/u.test(value))
    throw new Error(`Enter a ${field} on one line, up to ${limit} characters.`)
  return value.trim()
}

class Store {
  private db
  private home

  constructor(db: ReturnType<typeof database>, home: string) {
    this.db = db
    this.home = home
  }

  list(ideas: boolean, tag?: string, platform?: string, stage?: Stage) {
    const rows = this.db.prepare(`SELECT * FROM pieces WHERE deletedAt IS NULL AND (stage='idea')=?
      ORDER BY rowid DESC`).all(Number(ideas)) as unknown as Piece[]
    const filter = platform === undefined ? undefined : label(platform, 'platform').toLowerCase()
    const topic = tag === undefined ? undefined : label(tag, 'tag').toLowerCase()
    return rows.filter(p => (!topic || p.tag.toLowerCase() === topic) && (!filter || p.platform?.toLowerCase() === filter)
      && (stage === undefined || p.stage === stage))
  }

  get(key: string) {
    const item = this.db.prepare('SELECT * FROM pieces WHERE id=? AND deletedAt IS NULL').get(key) as Piece | undefined
    if (!item) throw new Error('That idea or piece is missing. Check the ID and try again.')
    return item
  }

  apply(change: Change) {
    if (change.command === 'idea') {
      const title = label(change.title, 'title', 200)
      const tag = change.tag === undefined ? '' : label(change.tag, 'tag')
      const key = id('c').slice(0, 13)
      this.db.prepare("INSERT INTO pieces (id, version, title, tag, stage) VALUES (?,1,?,?,'idea')").run(key, title, tag)
      return this.get(key)
    }
    const before = this.get(change.id)
    if (change.version !== undefined && before.version !== change.version)
      throw new Error('This piece has changed. Read the latest version and try again.')
    if (before.stage !== 'idea') throw new Error('This idea is already a piece. Use pieces to find it.')
    if (!['post', 'short-video', 'long-video', 'thread'].includes(change.format))
      throw new Error('Choose a format from post, short-video, long-video or thread.')
    const platform = label(change.platform, 'platform')
    const slug = Array.from(before.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')).slice(0, 60).join('').replace(/^-|-$/g, '')
    const file = 'content/scripts/' + (slug || 'script') + '-' + before.id + '.md'
    const path = pathIn(this.home, file)
    if (existsSync(path)) throw new Error('A script with this name already exists. Move it before developing this idea.')
    this.db.prepare(`UPDATE pieces SET version=version+1, stage='scripting', format=?, platform=?, scriptPath=? WHERE id=?`)
      .run(change.format, platform, file, before.id)
    save(path, '')
    return this.get(before.id)
  }
}
