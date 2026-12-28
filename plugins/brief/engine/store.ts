import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { database, id, localDay, now, pathIn, save, transaction } from '@alrai/kit'
import { memoryDigest } from '@alrai/memory'
import { labels, makePage, refreshLearned, type Section } from './page.ts'

export type Settings = { version: number, time: string, sections: Section[] }
export type Page = { day: string, markdown: string }
export type Change = { command: 'today' } | { command: 'configure', version: number, time?: string, sections?: string[] }
type Proposal = { command: 'today', day: string, version: number } | ({ command: 'configure' } & Settings)
type Request = { id: string, summary: string }
type History = { day: string, created: string }
const file = 'brief/brief.sqlite'

function pathFor(home: string, day: string) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || localDay(Date.parse(day + 'T12:00:00')) !== day)
    throw new Error('Choose a valid local date, like 2026-12-27.')
  return pathIn(home, 'brief/' + day + '.md')
}

export function show(home: string, day: string, db?: DatabaseSync): Page | null {
  const path = pathFor(home, day)
  if (!existsSync(path)) return null
  function load(store: DatabaseSync) {
    refresh(home, store, day)
    return { day, markdown: readFileSync(path, 'utf8') }
  }
  return db ? load(db) : write(home, load)
}

export function read<T>(home: string, run: (db?: DatabaseSync) => T) {
  const path = pathIn(home, file)
  if (!existsSync(path)) return run()
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 })
  try { return run(db) } finally { db.close() }
}

export function write<T>(home: string, run: (db: DatabaseSync) => T) {
  const db = database(home, file)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS history(day TEXT PRIMARY KEY, created TEXT NOT NULL, learned TEXT);
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, version INTEGER, time TEXT, sections TEXT);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, summary TEXT NOT NULL, proposal TEXT UNIQUE NOT NULL);`)
    return transaction(db, () => {
      if (!db.prepare('PRAGMA table_info(history)').all().some(column => column.name === 'learned'))
        db.exec('ALTER TABLE history ADD COLUMN learned TEXT')
      return run(db)
    })
  } finally { db.close() }
}

// Keep only IDs in SQLite. Check all linked facts in one memory read when listing history.
function refresh(home: string, db: DatabaseSync, only?: string) {
  // A restored Markdown file may predate the database or have no matching history row.
  const rows = only ? [{ day: only, learned: db.prepare('SELECT learned FROM history WHERE day=?').get(only)?.learned ?? null }]
    : db.prepare("SELECT day, learned FROM history WHERE learned IS NULL OR learned != '[]'").all()
  if (!rows.length) return
  const days = rows.map(row => ({
    day: String(row.day), ids: row.learned === null ? null : JSON.parse(String(row.learned)) as string[],
  }))
  const ids = days.flatMap(row => row.ids ?? [])
  const at = now(home)
  const live = new Map(ids.length ? memoryDigest(home, at, ids).learned.map(f => [f.id, f]) : [])
  for (const { day, ids } of days) {
    if (ids?.every(id => live.has(id))) continue
    const path = pathFor(home, day)
    if (!existsSync(path)) continue
    const original = readFileSync(path, 'utf8')
    const facts = ids ? ids.filter(id => live.has(id)).map(id => live.get(id)!)
      : memoryDigest(home, at, localDay(day + 'T12:00:00', -1)).learned
    const updated = refreshLearned(original, facts, ids === null)
    if (updated.markdown !== original) save(path, updated.markdown)
    db.prepare('UPDATE history SET learned=? WHERE day=?').run(JSON.stringify(updated.ids), day)
  }
}

export function history(home: string): History[] {
  if (!existsSync(pathIn(home, file))) return []
  return write(home, db => {
    refresh(home, db)
    const rows = db.prepare('SELECT day, created FROM history ORDER BY day DESC').all()
    return (rows as unknown as History[]).filter(row => existsSync(pathFor(home, row.day)))
  })
}

export function settings(db?: DatabaseSync): Settings {
  const row = db?.prepare('SELECT * FROM settings WHERE id=1').get()
  return row ? { version: Number(row.version), time: String(row.time), sections: JSON.parse(String(row.sections)) }
    : { version: 0, time: '07:30', sections: Object.keys(labels) as Section[] }
}

export function pending(db?: DatabaseSync): Request[] {
  return (db?.prepare('SELECT id, summary FROM requests ORDER BY rowid').all() ?? []) as Request[]
}

function checkVersion(current: Settings, version: number) {
  if (current.version !== version) throw new Error('Daily brief settings changed. Read the latest settings and try again.')
}

export function prepare(db: DatabaseSync, at: string, change: Change): Proposal {
  const current = settings(db)
  if (change?.command === 'today') return { command: 'today', day: localDay(at), version: current.version }
  if (change?.command !== 'configure' || (change.time === undefined && change.sections === undefined))
    throw new Error('Choose a brief time or at least one section.')
  checkVersion(current, change.version)
  const { time = current.time, sections = current.sections } = change
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new Error('Use a 24-hour time, like 07:30.')
  if (!Array.isArray(sections) || !sections.length || sections.some(s => typeof s !== 'string' || !Object.hasOwn(labels, s))
      || new Set(sections).size !== sections.length)
    throw new Error('Pick one or more sections from today, todos, approvals and learned. Use each only once.')
  return { command: 'configure', version: current.version, time, sections: sections as Section[] }
}

export function propose(db: DatabaseSync, proposal: Proposal) {
  const body = JSON.stringify(proposal)
  const existing = db.prepare('SELECT id, summary FROM requests WHERE proposal=?').get(body) as Request | undefined
  if (existing) return { ...existing, reused: true }
  const summary = proposal.command === 'today' ? `Save the Daily brief for ${proposal.day}`
    : `Set the Daily brief time to ${proposal.time} and include ${proposal.sections.map(s => labels[s]).join(', ')}`
  const key = id('b')
  db.prepare('INSERT INTO requests VALUES (?,?,?)').run(key, summary, body)
  return { id: key, summary, reused: false }
}

export function take(db: DatabaseSync, key: string): Proposal {
  const row = db.prepare('DELETE FROM requests WHERE id=? RETURNING proposal').get(key)
  if (!row) throw new Error('That Daily brief change is no longer waiting for your OK.')
  return JSON.parse(String(row.proposal))
}

export function apply(db: DatabaseSync, home: string, at: string, proposal: Proposal): Settings | Page {
  const current = settings(db)
  checkVersion(current, proposal.version)
  if (proposal.command === 'configure') {
    const { version, time, sections } = proposal
    db.prepare('INSERT OR REPLACE INTO settings VALUES (1,?,?,?)').run(version + 1, time, JSON.stringify(sections))
    return { version: version + 1, time, sections }
  }
  const { day } = proposal
  if (day !== localDay(at)) throw new Error('That day has passed. Ask for today’s brief instead.')
  const existing = show(home, day, db)
  if (existing) return existing
  const { markdown, ids } = makePage(home, at, current.sections, pending(db).length)
  db.prepare('INSERT OR REPLACE INTO history(day,created,learned) VALUES (?,?,?)').run(day, at, JSON.stringify(ids))
  save(pathFor(home, day), markdown)
  return { day, markdown }
}
