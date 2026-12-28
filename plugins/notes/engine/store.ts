import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { database, id, pathIn, save, transaction } from '@alrai/kit'
import { folder, label, NoteChanged, open, summary, unreadable, type Change, type Summary, type prepare } from './markdown.ts'

export type Filters = { tag?: string, pinned?: boolean, archived?: boolean, trash?: boolean }
type DB = ReturnType<typeof database>

const file = 'notes/notes.sqlite'

// Serialize the version check and file change across local clients. Nothing
// in the index supplies a file path for a read or write.
export function withNotes<T>(home: string, run: (db: DB) => T) {
  const db = database(home, file)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS notes(
      file TEXT PRIMARY KEY, trash INTEGER, stamp TEXT, sortKey TEXT,
      archived INTEGER, pinned INTEGER, summary TEXT, words TEXT);
      CREATE INDEX IF NOT EXISTS newest ON notes(trash, sortKey DESC);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, summary TEXT, proposal TEXT);`)
    return transaction(db, () => run(db))
  } finally { db.close() }
}

export type Request = { id: string, summary: string, reused?: boolean, session?: string, turn?: string }

export function pending(home: string): Request[] {
  if (!existsSync(pathIn(home, file))) return []
  const db = database(home, file)
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='requests'").get()) return []
    return db.prepare(`SELECT id, summary, json_extract(proposal, '$.session') AS session,
      json_extract(proposal, '$.turn') AS turn FROM requests ORDER BY rowid`).all()
      .map(row => ({ id: String(row.id), summary: String(row.summary),
        ...(row.session && row.turn ? { session: String(row.session), turn: String(row.turn) } : {}) }))
  } finally { db.close() }
}

export function propose(db: DB, change: Change, description: string, session?: string, turn?: string): Request {
  const proposal = JSON.stringify({ ...change, session, turn })
  const normalized = JSON.parse(proposal)
  const rows = db.prepare('SELECT id,proposal FROM requests WHERE summary=?').all(description)
  const existing = rows.find(row => isDeepStrictEqual(JSON.parse(String(row.proposal)), normalized))
  if (existing) return { id: String(existing.id), summary: description, reused: true }
  const key = id('r')
  db.prepare('INSERT INTO requests VALUES (?,?,?)').run(key, description, proposal)
  return { id: key, summary: description }
}

export function take(db: DB, key: string): Change {
  const row = db.prepare('DELETE FROM requests WHERE id=? RETURNING proposal').get(key)
  if (!row) throw new Error('That request is no longer waiting for approval.')
  const { session, turn, ...change } = JSON.parse(String(row.proposal))
  return change
}

// Search never writes. Reuse matching index entries, but read changed or
// unindexed Markdown in place. The next list call persists those changes.
export function search(home: string, filters: Filters, query: string) {
  const db = existsSync(pathIn(home, file)) ? database(home, file) : undefined
  try {
    const indexed = db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notes'").get()
    return list(home, indexed ? db : undefined, filters, query)
  } finally { db?.close() }
}

export function list(home: string, db: DB | undefined, filters: Filters, query?: string): Summary[] {
  const trash = filters.trash ?? false
  const archived = filters.archived ?? (trash || query !== undefined ? undefined : false)
  const terms = query === undefined ? [] : query.trim().toLowerCase().split(/\s+/)
  if (terms[0] === '') throw new Error('Give a word or phrase to search for.')
  const tag = filters.tag === undefined ? undefined : label(filters.tag).toLowerCase()
  const dir = folder(trash)
  const path = pathIn(home, dir)
  const cached = db?.prepare('SELECT file, stamp, sortKey, CASE WHEN NOT EXISTS ' +
    '(SELECT 1 FROM json_each(?) WHERE instr(words, value)=0) THEN summary END AS hit FROM notes WHERE trash=?')
    .all(JSON.stringify(terms), +trash)
  const old = new Map(cached?.map(row => [String(row.file), row]))
  const writer = query === undefined ? db : undefined
  const put = writer?.prepare('INSERT OR REPLACE INTO notes VALUES (?,?,?,?,?,?,?,?)')
  const results: { item: Summary, key: string }[] = []
  for (const entry of existsSync(path) ? readdirSync(path, { withFileTypes: true }) : []) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const file = dir + '/' + entry.name
    const id = entry.name.slice(0, -3)
    let modified: string | null = null
    try {
      const stat = lstatSync(join(path, entry.name), { bigint: true })
      if (!stat.isFile()) continue
      const stamp = ['3', stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
      const row = old.get(file)
      old.delete(file)
      if (row?.stamp === stamp) {
        if (row.hit) results.push({ item: JSON.parse(String(row.hit)), key: String(row.sortKey) })
        continue
      }
      modified = stat.mtime.toISOString()
      const { note, header } = open(home, id, trash, modified)
      const words = [note.title, ...note.tags, note.text, note.problem && header].join(' ').toLowerCase()
      // A frozen clock can give several notes the same creation instant.
      const key = (note.created ?? '') + '/' + String(stat.birthtimeNs).padStart(20, '0')
      const item = summary(note)
      put?.run(file, +trash, stamp, key, +note.archived, +note.pinned, JSON.stringify(item), words)
      if (terms.every(term => words.includes(term))) results.push({ item, key })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ERR_SQLITE_ERROR') throw error
      if (code === 'ENOENT') continue
      // Don't cache a temporary read failure. Retry on the next list or search.
      if (terms.every(term => entry.name.toLowerCase().includes(term))) {
        results.push({ item: summary(unreadable(id, trash, modified)), key: modified ?? '' })
      }
    }
  }
  const remove = writer?.prepare('DELETE FROM notes WHERE file=?')
  for (const file of old.keys()) remove?.run(file)
  return results.sort((a, b) => a.key < b.key ? 1 : a.key > b.key ? -1 : 0)
    .map(row => row.item)
    .filter(note => (archived === undefined || note.archived === archived)
      && (filters.pinned === undefined || note.pinned === filters.pinned)
      && (tag === undefined || note.tags.some(t => t.toLowerCase() === tag)))
}

export function apply(home: string, db: DB, { before, note, raw }: ReturnType<typeof prepare>) {
  const dest = pathIn(home, note.file)
  if (before && open(home, before.id, before.trash).note.version !== before.version) throw new NoteChanged()
  if (before?.file !== note.file && existsSync(dest))
    throw new Error('Another file already uses ' + note.file + '. Rename it before trying again.')
  db.prepare('DELETE FROM notes WHERE file=? OR file=?').run(before?.file ?? '', note.file)
  if (raw !== undefined) save(dest, raw)
  else {
    mkdirSync(pathIn(home, folder(note.trash)), { recursive: true })
    renameSync(pathIn(home, before!.file), dest)
  }
  return note
}
