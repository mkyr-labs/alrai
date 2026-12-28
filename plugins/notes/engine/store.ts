import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { database, id, pathIn, save, transaction } from '@alrai/kit'
import { filename, folder, label, NoteChanged, open, plainLines, readMarkdown, summary, unreadable, type Change, type Summary, type prepare } from './markdown.ts'

export type Filters = { tag?: string, pinned?: boolean, archived?: boolean, trash?: boolean }
type DB = ReturnType<typeof database>

const file = 'notes/notes.sqlite'

// Serialize the version check and file change across local clients. Nothing
// in the index supplies a file path for a read or write.
export function withNotes<T>(home: string, run: (db: DB) => T, purge = false) {
  const db = database(home, file)
  try {
    // On first use, build and fill the index in one commit.
    return transaction(db, () => {
      db.exec(`CREATE TABLE IF NOT EXISTS notes(
        file TEXT PRIMARY KEY, trash INTEGER, stamp TEXT, sortKey TEXT,
        archived INTEGER, pinned INTEGER, summary TEXT, words TEXT);
        CREATE INDEX IF NOT EXISTS newest ON notes(trash, sortKey DESC);
        CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, summary TEXT, proposal TEXT);`)
      return run(db)
    }, purge)
  } finally { db.close() }
}

type Comparison = { title: string, before: string, after: string }
function comparison({ title, before, after }: Comparison) {
  return [title, 'Before\n' + before, 'After\n' + after].join('\n\n')
}

export type Request = {
  id: string, summary: string, reused?: boolean, session?: string, turn?: string, stale?: string,
  preview?: Comparison & { shortened: boolean }
}

// Only these changes depend on the exact contents the member reviewed.
// Pin, tag and archive intentionally apply to the latest file.
function staleReason(home: string, change: Change) {
  if (change.command !== 'edit' && change.command !== 'append' && change.command !== 'delete' && change.command !== 'restore') return
  try {
    const { note } = open(home, change.id, change.command === 'restore')
    if (note.version !== change.version) return 'This note changed after the request.'
  } catch {
    return 'This note is no longer available.'
  }
}

export function pending(home: string): Request[] {
  if (!existsSync(pathIn(home, file))) return []
  const db = database(home, file)
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='requests'").get()) return []
    return db.prepare('SELECT id, summary, proposal FROM requests ORDER BY rowid').all().map(row => {
      const { session, turn, preview, ...change } = JSON.parse(String(row.proposal))
      const stale = staleReason(home, change)
      // Stale requests use the hub's plain Cancel card. Keep its reason visible.
      const summary = stale && preview ? comparison(preview) : String(row.summary)
      return { id: String(row.id), summary,
        ...(session && turn && { session, turn }), ...(preview && { preview }), ...(stale && { stale }) }
    })
  } finally { db.close() }
}

// Center the short card on the first change. Keep the complete comparison in
// the summary so every client can show the full edit before approval.
function previewEdit(full: Comparison) {
  const before = plainLines(full.before)
  const after = plainLines(full.after)
  let first = 0
  while (first < before.length && before[first] === after[first]) first++
  let suffix = 0
  const limit = Math.min(before.length, after.length) - first
  while (suffix < limit && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++
  function excerpt(text: string) {
    const line = first ? text.lastIndexOf('\n', first - 1) + 1 : 0
    const end = text.indexOf('\n', text.length - suffix)
    let from = Math.max(line, first - 40)
    if (/[\uDC00-\uDFFF]/.test(text.charAt(from))) from--
    let to = Math.min(end < 0 ? text.length : end, from + 120)
    if (/[\uDC00-\uDFFF]/.test(text.charAt(to))) to++
    const detail = text.slice(from, to).replace(/\s+/g, ' ').trim()
    if (!detail) return '(empty)'
    return (from > line ? '…' : '') + detail + (to < text.length && text[to] !== '\n' ? '…' : '')
  }
  const oldText = excerpt(before), newText = excerpt(after)
  return { title: full.title, before: oldText, after: newText, shortened: oldText !== full.before || newText !== full.after }
}

export function propose(db: DB, change: Change, detail: string | Comparison, session?: string, turn?: string): Request {
  const description = typeof detail === 'string' ? detail : comparison(detail)
  const preview = typeof detail === 'string' ? undefined : previewEdit(detail)
  const proposal = JSON.stringify({ ...change, session, turn, preview })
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
  const { session, turn, preview, ...change } = JSON.parse(String(row.proposal))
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
      // pathIn checked the folder. Check the directory entry once for both
      // its index stamp and whether it is a regular file, never a link.
      const source = join(path, entry.name)
      const stat = lstatSync(source, { bigint: true })
      if (!stat.isFile()) continue
      const stamp = ['4', stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
      const row = old.get(file)
      old.delete(file)
      if (row?.stamp === stamp) {
        if (row.hit) results.push({ item: JSON.parse(String(row.hit)), key: String(row.sortKey) })
        continue
      }
      modified = stat.mtime.toISOString()
      const { note, header } = readMarkdown(source, id, trash, modified)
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

export function purge(home: string, db: DB, key: string, version?: string) {
  const file = filename(key, true)
  const path = pathIn(home, file)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('Move it to Trash first.')
  // The index and requests use exact filenames, even on case-insensitive disks.
  if (!readdirSync(pathIn(home, folder(true))).includes(key + '.md')) throw new Error('Use the exact note ID from Trash.')
  if (version !== undefined && open(home, key, true).note.version !== version) throw new NoteChanged()
  // A manual move can leave a stale active index entry. Preserve a same-name live note.
  const active = filename(key, false)
  const live = existsSync(pathIn(home, active))
  db.prepare('DELETE FROM notes WHERE file=? OR file=?').run(file, live ? null : active)
  db.prepare(`DELETE FROM requests WHERE json_extract(proposal,'$.id')=?
    AND (?=0 OR json_extract(proposal,'$.command')='restore')`).run(key, Number(live))
  unlinkSync(path)
  return { purged: key }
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
