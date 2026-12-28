import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { database, id, pathIn, transaction } from '@alrai/kit'
import { date, fields, latestDue, nextDay, shift, type Change, type Entry, type Fields, type Request, type Target } from '../calendar.ts'

type Row = Fields & { id: string, version: number }

const file = 'planner/planner.sqlite'

export function withPlan<T>(home: string, run: (store: Store) => T, readOnly = false) {
  if (readOnly) {
    const path = pathIn(home, file)
    if (!existsSync(path)) return run(new Store())
    // SQLite needs write access to roll back an interrupted transaction before reading.
    const db = new DatabaseSync(path, { readOnly: !existsSync(path + '-journal'), timeout: 5000 })
    try {
      db.exec('BEGIN')
      return run(new Store(db))
    } finally { db.close() }
  }
  const db = database(home, file)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS items(
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, kind TEXT, title TEXT, day TEXT, time TEXT,
      minutes INTEGER, detail TEXT, colour TEXT, repeat TEXT, reminder INTEGER);
      CREATE TABLE IF NOT EXISTS exceptions(
        item TEXT REFERENCES items ON DELETE CASCADE, day TEXT, state TEXT, PRIMARY KEY(item,day));
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, proposal TEXT NOT NULL);`)
    return transaction(db, () => run(new Store(db)))
  } finally { db.close() }
}

export class Store {
  private connection?: DatabaseSync
  private loaded?: Row[]
  private stops = new Map<string, string>()
  private states = new Map<string, string>()

  constructor(db?: DatabaseSync) {
    this.connection = db
  }

  private get db() {
    if (!this.connection) throw new Error('Planner is open for reading only.')
    return this.connection
  }

  // Checking for new connector requests should not load the entire calendar.
  private get rows() {
    if (!this.connection) return []
    if (this.loaded) return this.loaded
    this.loaded = this.db.prepare('SELECT * FROM items ORDER BY day,time,title').all() as unknown as Row[]
    for (const row of this.db.prepare('SELECT * FROM exceptions').all()) {
      if (row.state === 'stop') this.stops.set(String(row.item), String(row.day))
      else this.states.set(String(row.item) + row.day, String(row.state))
    }
    return this.loaded
  }

  private occurrence(row: Row, day: string): Entry | undefined {
    if (day >= (this.stops.get(row.id) ?? '9999')) return
    const state = this.states.get(row.id + day)
    if (state === 'skip') return
    // Older ticks only recorded "done". Their due date is the best available fallback.
    const doneOn = state === 'done' ? day : state?.startsWith('done:') ? state.slice(5) : undefined
    return { ...row, start: row.day, day, done: doneOn !== undefined, doneOn }
  }

  list(from: string, to: string) {
    date(to)
    if (to < from || to > shift(from, 365)) throw new Error('Choose a range of up to 366 days.')
    const result: Entry[] = []
    for (const row of this.rows) {
      if (!row.day) continue
      const stop = this.stops.get(row.id)
      let day = nextDay(row, from)
      while (day && day <= to && (!stop || day < stop)) {
        const entry = this.occurrence(row, day)
        if (entry) result.push(entry)
        if (row.repeat === 'none' || day === to) break
        day = nextDay(row, shift(day, 1))
      }
    }
    return result.sort(order)
  }

  // Missed repeats count as one outstanding task. Once done, advance to the next date.
  private next(row: Row, today: string, keepTick = false) {
    if (!row.day) return this.occurrence(row, '')
    const stop = this.stops.get(row.id)
    if (stop && today >= stop) return
    let day = row.kind === 'todo' ? latestDue(row, today) : nextDay(row, today) ?? row.day
    while (day && (!stop || day < stop)) {
      const item = this.occurrence(row, day)
      if (item && (keepTick || !item.done || row.repeat === 'none')) return item
      day = nextDay(row, shift(day, 1)) ?? ''
    }
  }

  search(query: string, today: string, tasksOnly = false) {
    const words = query.trim().toLowerCase().split(/\s+/)
    const result: Entry[] = []
    for (const row of this.rows) {
      if (tasksOnly && row.kind !== 'todo') continue
      const text = (row.title + ' ' + row.detail).toLowerCase()
      if (words.every(w => text.includes(w))) {
        const item = this.next(row, today, tasksOnly)
        if (item) result.push(item)
      }
    }
    return result.sort(order)
  }

  private get(target: Target, today: string) {
    const row = this.rows.find(r => r.id === target.id)
    if (row && (target.version === undefined || row.version === target.version)) {
      if (target.occurrence === undefined) return this.next(row, today)
      if (!row.day && target.occurrence === '') return this.occurrence(row, '')
      date(target.occurrence)
      if (nextDay(row, target.occurrence) === target.occurrence) return this.occurrence(row, target.occurrence)
    }
  }

  preview(change: Change, today: string): Pick<Request, 'before' | 'after' | 'change'> {
    if (change.command === 'add') return { change, after: fields(change.fields) }
    const before = this.get(change, today)
    if (!before) throw new Error('This item changed or was removed. Reopen it and try again.')
    const target = { id: before.id, version: before.version, occurrence: before.day }
    switch (change.command) {
      case 'delete':
        if (change.series !== undefined && typeof change.series !== 'boolean') throw new Error('Choose which dates to delete.')
        return { change: { ...change, ...target }, before }
      case 'done':
        if (before.kind !== 'todo' || (change.done !== undefined && typeof change.done !== 'boolean'))
          throw new Error('Choose a to-do to check off.')
        return { change: { ...change, ...target }, before }
      case 'move':
        return { change: { ...change, ...target }, before,
          after: fields({ ...before, day: change.day, time: change.time ?? before.time, repeat: 'none' }) }
      case 'edit': {
        const day = change.fields.repeat === 'none' ? before.day : before.start
        return { change: { ...change, ...target }, before, after: fields({ ...before, day, ...change.fields }) }
      }
      default: throw new Error('Unknown Planner change.')
    }
  }

  private insert(item: Fields, doneOn?: string) {
    const key = id('p')
    this.db.prepare('INSERT INTO items VALUES (?,1,?,?,?,?,?,?,?,?,?)')
      .run(key, item.kind, item.title, item.day, item.time, item.minutes, item.detail, item.colour, item.repeat, item.reminder)
    if (doneOn !== undefined)
      this.db.prepare('INSERT INTO exceptions VALUES (?,?,?)').run(key, item.day, 'done:' + doneOn)
    return { ...item, id: key, version: 1, start: item.day, done: doneOn !== undefined, doneOn }
  }

  apply(change: Change, today: string): Entry {
    const { before, after } = this.preview(change, today)
    if (!before) return this.insert(after!)
    const key = before.id
    const db = this.db
    const version = before.version + 1
    const state = (value: string) => {
      db.prepare('INSERT OR REPLACE INTO exceptions VALUES (?,?,?)').run(key, before.day, value)
      db.prepare('UPDATE items SET version=? WHERE id=?').run(version, key)
    }
    if (change.command === 'done') {
      const done = change.done ?? true
      if (done) state('done:' + today)
      else {
        db.prepare('DELETE FROM exceptions WHERE item=? AND day=?').run(key, before.day)
        db.prepare('UPDATE items SET version=? WHERE id=?').run(version, key)
      }
      return { ...before, version, done, doneOn: done ? today : undefined }
    }
    if (change.command === 'delete') {
      if (before.repeat !== 'none' && !change.series) state('skip')
      else db.prepare('DELETE FROM items WHERE id=?').run(key)
      return before
    }
    if (change.command === 'move' && before.repeat !== 'none') {
      state('skip')
      return this.insert(after!, before.doneOn)
    }
    const item = after!
    const doneOn = item.kind === 'todo' ? before.doneOn : undefined
    // Stop at the selected date, retaining the original series and all its earlier
    // exceptions. The last occurrence becomes an independent, editable item.
    if (before.repeat !== 'none' && item.repeat === 'none' && before.day > before.start) {
      db.prepare('DELETE FROM exceptions WHERE item=? AND day>=?').run(key, before.day)
      state('stop')
      return this.insert(item, doneOn)
    }
    db.prepare('UPDATE items SET version=?,kind=?,title=?,day=?,time=?,minutes=?,detail=?,colour=?,repeat=?,reminder=? WHERE id=?')
      .run(version, item.kind, item.title, item.day, item.time, item.minutes, item.detail, item.colour, item.repeat, item.reminder, key)
    if (before.repeat !== 'none' && item.repeat === 'none') {
      // A detached date must not leave the newly single item hidden by an old skip.
      db.prepare('DELETE FROM exceptions WHERE item=?').run(key)
      if (doneOn !== undefined)
        db.prepare('INSERT INTO exceptions VALUES (?,?,?)').run(key, item.day, 'done:' + doneOn)
    } else if (item.kind !== before.kind) db.prepare("DELETE FROM exceptions WHERE item=? AND state <> 'skip'").run(key)
    else if (before.repeat === 'none' && item.day !== before.day)
      db.prepare('UPDATE exceptions SET day=? WHERE item=? AND day=?').run(item.day, key, before.day)
    return { ...item, version, id: key, start: item.day, done: doneOn !== undefined, doneOn }
  }

  propose(change: Change, today: string, session = '', turn = '') {
    // A client may retry after losing an approval form. Compare the same JSON
    // representation we persist, under the write lock, including the target version.
    const preview = this.preview(change, today)
    const normalized = JSON.parse(JSON.stringify(preview.change))
    const existing = this.pending().find(r => r.session === session && r.turn === turn &&
      isDeepStrictEqual(r.change, normalized))
    if (existing) return { ...existing, reused: true }
    const request = { ...preview, session, turn, id: id('r') }
    this.db.prepare('INSERT INTO requests VALUES (?,?)').run(request.id, JSON.stringify(request))
    return request
  }

  pending(): Request[] {
    if (!this.connection) return []
    return this.db.prepare('SELECT proposal FROM requests ORDER BY rowid').all().map(row => JSON.parse(String(row.proposal)))
  }

  take(key: string) {
    const row = this.db.prepare('DELETE FROM requests WHERE id=? RETURNING proposal').get(key)
    if (!row) throw new Error('That request is no longer waiting for approval.')
    return JSON.parse(String(row.proposal)) as Request
  }
}

function order(a: Entry, b: Entry) {
  return (a.day || '9999').localeCompare(b.day || '9999') || (a.time || '24:00').localeCompare(b.time || '24:00') || a.title.localeCompare(b.title)
}
