import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { database, id, localDay, now, pathIn, save, transaction } from '@alrai/kit'
import { memoryDigest } from '@alrai/memory'
import { labels, makePage, refreshLearned, type SavedLine, type Section } from './page.ts'

export type Settings = { version: number, time: string, sections: Section[] }
export type Page = { day: string, markdown: string }
export type Change = { command: 'today' } | { command: 'configure', version: number, time?: string, sections?: string[] }
type Proposal = { command: 'today', day: string } | ({ command: 'configure' } & Settings)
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
  // SQLite needs write access to roll back an interrupted transaction before reading.
  const db = new DatabaseSync(path, { readOnly: !existsSync(path + '-journal'), timeout: 5000 })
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

// Check linked facts in one read. A page without links is never rewritten by guesswork.
function refresh(home: string, db: DatabaseSync, only?: string) {
  const rows = db.prepare("SELECT day, learned FROM history WHERE learned != '[]' AND (? IS NULL OR day=?)")
    .all(only ?? null, only ?? null)
  if (!rows.length) return
  const days = rows.map(row => ({ day: String(row.day), saved: JSON.parse(String(row.learned)) as SavedLine[] }))
  const ids = days.flatMap(row => row.saved.flatMap(line => typeof line === 'string' ? [line] : line.ids))
  const memory = memoryDigest(home, now(home), ids)
  const forgotten = new Set(memory.forgotten)
  const live = new Map(memory.learned.map(f => [f.id, f.text]))
  for (const { day, saved } of days) {
    // Upgrade old ID-only links when their text is available. Otherwise wait for explicit Forget.
    if (!saved.some(line => typeof line === 'string' ? live.has(line) : line.ids.some(id => forgotten.has(id)))) continue
    const path = pathFor(home, day)
    if (!existsSync(path)) continue
    const original = readFileSync(path, 'utf8')
    const updated = refreshLearned(original, saved, live, forgotten)
    if (updated.markdown !== original) save(path, updated.markdown)
    db.prepare('UPDATE history SET learned=? WHERE day=?').run(JSON.stringify(updated.linked), day)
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

export function pending(day: string, db?: DatabaseSync): Request[] {
  return (db?.prepare(`SELECT id, summary FROM requests
    WHERE json_extract(proposal, '$.command') != 'today' OR json_extract(proposal, '$.day') = ?
    ORDER BY rowid`).all(day) ?? []) as Request[]
}

function checkVersion(current: Settings, version: number) {
  if (current.version !== version) throw new Error('Daily brief settings changed. Read the latest settings and try again.')
}

export function prepare(db: DatabaseSync, at: string, change: Change): Proposal {
  if (change?.command === 'today') return { command: 'today', day: localDay(at) }
  if (change?.command !== 'configure' || (change.time === undefined && change.sections === undefined))
    throw new Error('Choose a brief time or at least one section.')
  const current = settings(db)
  checkVersion(current, change.version)
  const { time = current.time, sections = current.sections } = change
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new Error('Use a 24-hour time, like 07:30.')
  if (!Array.isArray(sections) || !sections.length || sections.some(s => typeof s !== 'string' || !Object.hasOwn(labels, s))
      || new Set(sections).size !== sections.length)
    throw new Error('Pick one or more sections from today, todos, approvals and learned. Use each only once.')
  return { command: 'configure', version: current.version, time, sections: sections as Section[] }
}

export function propose(db: DatabaseSync, home: string, proposal: Proposal) {
  if (proposal.command === 'today' && existsSync(pathFor(home, proposal.day)))
    throw new Error("Today's brief is already saved. Use show.")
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
  if (proposal.command === 'configure') {
    checkVersion(current, proposal.version)
    const { version, time, sections } = proposal
    db.prepare('INSERT OR REPLACE INTO settings VALUES (1,?,?,?)').run(version + 1, time, JSON.stringify(sections))
    return { version: version + 1, time, sections }
  }
  const { day } = proposal
  if (day !== localDay(at)) throw new Error('That day has passed. Ask for today’s brief instead.')
  db.exec("DELETE FROM requests WHERE json_extract(proposal, '$.command') = 'today'")
  const existing = show(home, day, db)
  if (existing) return existing
  const { markdown, linked } = makePage(home, at, current.sections, pending(day, db).length)
  db.prepare('INSERT OR REPLACE INTO history(day,created,learned) VALUES (?,?,?)').run(day, at, JSON.stringify(linked))
  save(pathFor(home, day), markdown)
  return { day, markdown }
}
