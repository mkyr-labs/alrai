import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { database, id, pathIn, save, transaction } from '@alrai/kit'
import { folder, label, NoteChanged, open, summary, type Change, type Summary, type prepare } from './markdown.ts'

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

function refresh(home: string, db: DB, trash: boolean) {
  const dir = folder(trash)
  const path = pathIn(home, dir)
  const old = new Map(db.prepare('SELECT file,stamp FROM notes WHERE trash=?').all(+trash).map(r => [String(r.file), r.stamp]))
  const put = db.prepare('INSERT OR REPLACE INTO notes VALUES (?,?,?,?,?,?,?,?)')
  for (const entry of existsSync(path) ? readdirSync(path, { withFileTypes: true }) : []) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const file = dir + '/' + entry.name
    try {
      // Check the directory once and never follow a linked file. open() checks
      // the full path again before reading the contents of a changed note.
      const stat = lstatSync(join(path, entry.name), { bigint: true })
      if (!stat.isFile()) continue
      const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
      if (old.get(file) !== stamp) {
        const { note, header } = open(home, entry.name.slice(0, -3), trash)
        const words = [note.title, ...note.tags, note.text, note.problem && header].join(' ').toLowerCase()
        // A frozen clock can give several notes the same creation instant.
        // Break ties by file creation order, independent of the directory scan.
        const sortKey = (note.created ?? '') + '/' + String(stat.birthtimeNs).padStart(20, '0')
        put.run(file, +trash, stamp, sortKey, +note.archived, +note.pinned, JSON.stringify(summary(note)), words)
      }
      old.delete(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_SQLITE_ERROR') throw error
      console.warn('Skipped ' + file + '. ' + (error instanceof Error ? error.message : 'Check the file.'))
    }
  }
  const remove = db.prepare('DELETE FROM notes WHERE file=?')
  for (const file of old.keys()) remove.run(file)
}

export function list(home: string, db: DB, filters: Filters, query?: string): Summary[] {
  const trash = filters.trash ?? false
  const archived = filters.archived ?? (trash || query !== undefined ? undefined : false)
  const words = query === undefined ? [] : query.trim().toLowerCase().split(/\s+/)
  if (words[0] === '') throw new Error('Give a word or phrase to search for.')
  const tag = filters.tag === undefined ? undefined : label(filters.tag).toLowerCase()
  refresh(home, db, trash)
  const conditions = ['trash=?']
  const values: (number | string)[] = [+trash]
  if (archived !== undefined) { conditions.push('archived=?'); values.push(+archived) }
  if (filters.pinned !== undefined) { conditions.push('pinned=?'); values.push(+filters.pinned) }
  if (words.length) {
    conditions.push('NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(words, value)=0)')
    values.push(JSON.stringify(words))
  }
  const rows = db.prepare('SELECT summary FROM notes WHERE ' + conditions.join(' AND ') + ' ORDER BY sortKey DESC')
    .all(...values)
  return rows.map(row => JSON.parse(String(row.summary)) as Summary)
    .filter(note => tag === undefined || note.tags.some(t => t.toLowerCase() === tag))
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
