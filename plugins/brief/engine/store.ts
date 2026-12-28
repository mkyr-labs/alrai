import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { database, id, localDay, now, pathIn, save, transaction } from '@alrai/kit'
import { displayDate, displayTime } from '@alrai/kit/day'
import { readMemory } from './sources.ts'
import { labels, type Section } from '../sections.ts'
import { hash, makePage, pageLinks, refreshLearned, updateToday, type SavedLine } from './page.ts'

export type Settings = { version: number, time: string, sections: Section[] }
export type Page = { day: string, markdown: string }
export type Change = { command: 'today' } | { command: 'configure', version: number, time?: string, sections?: string[] }
type Proposal = { command: 'today', day: string } | ({ command: 'configure' } & Settings)
type Request = { id: string, summary: string, session?: string, turn?: string }
type History = { day: string, created: string }
const file = 'brief/brief.sqlite'

function pathFor(home: string, day: string, copy = '') {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || localDay(Date.parse(day + 'T12:00:00')) !== day)
    throw new Error('Choose a valid local date, like 2026-12-27.')
  if (copy && !/^b[0-9a-f]{32}$/.test(copy)) throw new Error('Invalid brief in the trash.')
  if (copy) return pathIn(home, `brief/.trash/${day}-${copy}.md`)
  return pathIn(home, 'brief/' + day + '.md')
}

function loadPage(home: string, db: DatabaseSync | undefined, at: string, day: string) {
  const path = pathFor(home, day)
  const row = db?.prepare('SELECT * FROM history WHERE day=?').get(day)
  let markdown = existsSync(path) ? readFileSync(path, 'utf8') : null
  if (db && markdown && day === localDay(at) && row?.sources) {
    const updated = updateToday(home, at, markdown, JSON.parse(String(row.sources)), pending(day, db).length)
    if (updated) {
      if (updated.markdown !== markdown) {
        if (readFileSync(path, 'utf8') !== markdown) throw new Error('This brief changed. Open it again.')
        save(path, updated.markdown)
        markdown = updated.markdown
      }
      const sources = JSON.stringify(updated.sources)
      if (sources !== row.sources) {
        db.prepare('UPDATE history SET sources=? WHERE day=?').run(sources, day)
        row.sources = sources
      }
    }
  }
  return { markdown, row }
}

export function show(home: string, day: string, db?: DatabaseSync): Page | null {
  const path = pathFor(home, day)
  if (!db && !existsSync(path) && !existsSync(pathIn(home, file))) return null
  function load(store: DatabaseSync) {
    refresh(home, store, day)
    const { markdown } = loadPage(home, store, now(home), day)
    return markdown === null ? null : { day, markdown }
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
    db.exec(`CREATE TABLE IF NOT EXISTS history(day TEXT PRIMARY KEY, created TEXT NOT NULL, learned TEXT, sources TEXT, manual TEXT);
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, version INTEGER, time TEXT, sections TEXT);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, summary TEXT NOT NULL, proposal TEXT UNIQUE NOT NULL, session TEXT, turn TEXT);`)
    return transaction(db, () => {
      for (const [table, fields] of [['history', ['learned', 'sources', 'manual']], ['requests', ['session', 'turn']]] as const) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all()
        for (const field of fields) if (!columns.some(column => column.name === field))
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${field} TEXT`)
      }
      return run(db)
    })
  } finally { db.close() }
}

// Check linked facts in one read. A page without links is never rewritten by guesswork.
function refresh(home: string, db: DatabaseSync, from = '', through = from || '9999-12-31') {
  // Undo keeps the generated line hashes for each copy in the trash, even if
  // a new brief is created for the same day. Forget covers every copy.
  const rows = db.prepare(`SELECT day, learned, '' AS copy FROM history WHERE learned != '[]' AND day BETWEEN ? AND ?
    UNION ALL SELECT day, item.value, item.key FROM history, json_each(manual, '$.trash') item
      WHERE day BETWEEN ? AND ? AND item.value != '[]'`).all(from, through, from, through)
  if (!rows.length) return
  const days = rows.map(row => ({ day: String(row.day), copy: String(row.copy), saved: JSON.parse(String(row.learned)) as SavedLine[] }))
  const ids = days.flatMap(row => row.saved.flatMap(line => typeof line === 'string' ? [line] : line.ids))
  const memory = readMemory(home, now(home), ids)
  if (!memory) return
  const forgotten = new Set(memory.forgotten)
  const live = new Map(memory.learned.map(f => [f.id, f.text]))
  for (const { day, copy, saved } of days) {
    // Upgrade old ID-only links when their text is available. Otherwise wait for explicit Forget.
    if (!saved.some(line => typeof line === 'string' ? live.has(line) : line.ids.some(id => forgotten.has(id)))) continue
    const path = pathFor(home, day, copy)
    if (!existsSync(path)) continue
    const original = readFileSync(path, 'utf8')
    const updated = refreshLearned(original, saved, live, forgotten)
    if (updated.markdown !== original) save(path, updated.markdown)
    const links = JSON.stringify(updated.linked)
    if (copy) db.prepare('UPDATE history SET manual=json_set(manual,?,json(?)) WHERE day=?').run('$.trash.' + copy, links, day)
    else db.prepare('UPDATE history SET learned=? WHERE day=?').run(links, day)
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

// Bound the sidebar and its Forget check to one month, even with years of pages.
export function view(home: string, at: string, day = localDay(at), month = day.slice(0, 7)) {
  pathFor(home, day)
  const from = month + '-01', through = month + '-31'
  pathFor(home, from)
  const months = new Set([localDay(at).slice(0, 7), month])
  function load(db?: DatabaseSync) {
    if (db) {
      refresh(home, db, from, through)
      if (!day.startsWith(month)) refresh(home, db, day)
      for (const row of db.prepare("SELECT DISTINCT substr(day,1,7) AS month FROM history WHERE json_extract(manual,'$.skipped') IS NULL").all())
        months.add(String(row.month))
    }
    const days = db?.prepare('SELECT day FROM history WHERE day BETWEEN ? AND ? ORDER BY day DESC').all(from, through)
      .map(row => String(row.day)).filter(date => existsSync(pathFor(home, date))) ?? []
    const { markdown, row } = loadPage(home, db, at, day)
    const links = markdown && row ? pageLinks(markdown, JSON.parse(String(row.sources ?? '[]')), JSON.parse(String(row.learned ?? '[]'))) : {}
    return {
      at, day, month, months: [...months].sort().reverse(), days, markdown, links, settings: settings(db),
      created: row ? String(row.created) : undefined, skipped: Boolean(row?.manual && JSON.parse(String(row.manual)).skipped),
    }
  }
  return existsSync(pathIn(home, file)) ? write(home, load) : load()
}

// Check again inside the transaction so another window cannot trigger a second notice.
export function scheduled(home: string, at: string) {
  const day = localDay(at)
  const time = new Date(at).toTimeString().slice(0, 5)
  const path = pathFor(home, day)
  const due = (db?: DatabaseSync) => time >= settings(db).time &&
    !db?.prepare('SELECT 1 FROM history WHERE day=?').get(day)
  if (existsSync(path) || !read(home, due)) return
  return write(home, db => {
    if (existsSync(path) || !due(db)) return
    apply(db, home, at, { command: 'today', day })
    return { notice: 'Today’s brief is ready.' }
  })
}

export function create(home: string, at: string) {
  const day = localDay(at)
  return write(home, db => {
    if (existsSync(pathFor(home, day))) return { day }
    const page = apply(db, home, at, { command: 'today', day }) as Page
    const token = id('b')
    db.prepare("UPDATE history SET manual=json_set(coalesce(manual,'{}'),'$.token',?) WHERE day=?")
      .run(hash(token + page.markdown), day)
    return { day, token }
  })
}

export function undo(home: string, day: string, token: string) {
  const path = pathFor(home, day)
  return write(home, db => {
    const row = db.prepare("SELECT json_extract(manual,'$.token') AS token FROM history WHERE day=?").get(day)
    if (!row?.token || !existsSync(path) || row.token !== hash(token + readFileSync(path, 'utf8')))
      throw new Error('This brief has changed. It was left in place.')
    mkdirSync(pathIn(home, 'brief/.trash'), { recursive: true })
    const copy = id('b')
    db.prepare(`UPDATE history SET manual=json_set(json_remove(manual,'$.token'),'$.skipped',1,?,json(learned)),
      learned='[]', sources=NULL WHERE day=?`).run('$.trash.' + copy, day)
    renameSync(path, pathFor(home, day, copy))
    return { day }
  })
}

export function settings(db?: DatabaseSync): Settings {
  const row = db?.prepare('SELECT * FROM settings WHERE id=1').get()
  return row ? { version: Number(row.version), time: String(row.time), sections: JSON.parse(String(row.sections)) }
    : { version: 0, time: '07:30', sections: Object.keys(labels) as Section[] }
}

export function pending(day: string, db?: DatabaseSync): Request[] {
  const rows = db?.prepare(`SELECT * FROM requests
    WHERE json_extract(proposal, '$.command') != 'today' OR json_extract(proposal, '$.day') = ?
    ORDER BY rowid`).all(day) ?? []
  return rows.map(({ id, summary, session, turn }) => ({
    id: String(id), summary: String(summary), ...(session && turn ? { session: String(session), turn: String(turn) } : {}),
  }))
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

function summarize(current: Settings, next: Proposal) {
  if (next.command === 'today') return `Save today's brief (${displayDate(next.day, next.day)})`
  const changes = []
  if (current.time !== next.time) changes.push(`Brief time ${displayTime(current.time)} → ${displayTime(next.time)}`)
  const common = (s: Section) => current.sections.includes(s) && next.sections.includes(s)
  const added = next.sections.filter(s => !common(s))
  const removed = current.sections.filter(s => !common(s))
  const names = (sections: Section[]) => sections.map(key => labels[key]).join(', ')
  if (current.sections.filter(common).join() !== next.sections.filter(common).join())
    changes.push('Sections in order · ' + names(next.sections))
  else if (added.length) changes.push('Include ' + names(added))
  if (removed.length) changes.push('Leave out ' + names(removed))
  if (!changes.length) throw new Error('Your Daily brief already uses these settings.')
  return changes.join(' · ')
}

export function propose(db: DatabaseSync, home: string, proposal: Proposal, session = '', turn = '') {
  if (proposal.command === 'today' && existsSync(pathFor(home, proposal.day)))
    throw new Error("Today's brief is already saved. Use show.")
  const body = JSON.stringify(proposal)
  const existing = db.prepare('SELECT id, summary FROM requests WHERE proposal=?').get(body) as Request | undefined
  if (existing) return { ...existing, reused: true }
  const summary = summarize(settings(db), proposal)
  const key = id('b')
  db.prepare('INSERT INTO requests(id,summary,proposal,session,turn) VALUES (?,?,?,?,?)').run(key, summary, body, session, turn)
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
  const { markdown, linked, sources } = makePage(home, at, current.sections, pending(day, db).length)
  db.prepare(`INSERT INTO history(day,created,learned,sources) VALUES (?,?,?,?)
    ON CONFLICT(day) DO UPDATE SET created=excluded.created, learned=excluded.learned, sources=excluded.sources,
      manual=json_remove(manual,'$.skipped','$.token')`)
    .run(day, at, JSON.stringify(linked), JSON.stringify(sources))
  save(pathFor(home, day), markdown)
  return { day, markdown }
}
