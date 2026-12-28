import { existsSync } from 'node:fs'
import { database, id, pathIn, transaction } from '@alrai/kit'
import { decimal, fields, type Add, type Entry, type Fields, type Period } from './ledger.ts'
import type { Csv } from './csv.ts'

export type Change = ({ command: 'add' } & Add)
  | ({ command: 'edit', id: string, version: number } & Partial<Add>)
  | { command: 'delete' | 'restore', id: string, version: number }
export type Import = { command: 'import', review?: string } & Csv
export type Export = { command: 'export' } & Period
export type Write = Change | Import | Export
export type Origin = { session?: string, turn?: string }
export type Request = Origin & { id: string, summary: string, stale?: string }
type Proposal = Request & { change: Write, snapshot?: string }

const file = 'money/money.sqlite'

export function readLedger<T>(home: string, today: string, run: (store?: Store) => T) {
  if (!existsSync(pathIn(home, file))) return run()
  const db = database(home, file)
  try {
    db.exec('PRAGMA query_only=ON')
    return run(new Store(db, today))
  } finally { db.close() }
}

export function withLedger<T>(home: string, today: string, run: (store: Store) => T, purge = false) {
  const db = database(home, file)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS entries(
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, trashed INTEGER NOT NULL DEFAULT 0,
      day TEXT NOT NULL, amountMinor INTEGER NOT NULL CHECK(amountMinor > 0),
      currency TEXT NOT NULL, direction TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      category TEXT NOT NULL, party TEXT NOT NULL, note TEXT NOT NULL, source TEXT) STRICT;
      CREATE INDEX IF NOT EXISTS entries_day ON entries(trashed, day);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, proposal TEXT NOT NULL);`)
    return transaction(db, () => run(new Store(db, today)), purge)
  } finally { db.close() }
}

// SQLite reads integers as JS numbers by default. Keep the full 64 bits.
const columns = `id,version,trashed,day,CAST(amountMinor AS TEXT) AS amountMinor,
  currency,direction,kind,status,category,party,note`
function entry(row: Record<string, unknown>) {
  const amount = decimal(String(row.amountMinor), String(row.currency))
  return { ...row, amount, trashed: Boolean(row.trashed) } as Entry
}

export class Store {
  private db
  today
  constructor(db: ReturnType<typeof database>, today: string) {
    this.db = db
    this.today = today
  }

  list({ from, to }: { from: string, to: string }, trash = false) {
    return this.db.prepare(`SELECT ${columns}, source IS NOT NULL AS imported FROM entries WHERE trashed=? AND day BETWEEN ? AND ?
      ORDER BY day,rowid`).all(Number(trash), from, to).map(({ imported, ...row }) =>
        trash && imported ? { ...entry(row), fromImport: true } : entry(row))
  }

  sources() {
    return this.db.prepare(`SELECT ${columns},source FROM entries
      WHERE source IS NULL OR source NOT LIKE 'undone:%' ORDER BY rowid`).all()
      .map(row => ({ ...entry(row), source: row.source as string | null }))
  }

  suggestions() {
    const rows = this.db.prepare(`SELECT currency,direction,kind,party,category,source
      FROM entries WHERE trashed=0 ORDER BY rowid DESC`).all() as unknown as
      (Pick<Fields, 'currency' | 'direction' | 'kind' | 'party' | 'category'> & { source: string | null })[]
    const last = rows.find(row => !row.source) ?? rows[0]
    if (!last) return
    const ordinary = rows.filter(row => row.kind === 'income' || row.kind === 'spending')
    const kind = (ordinary.find(row => !row.source) ?? ordinary[0])?.kind ?? 'income'
    const direction = kind === 'income' ? 'in' as const : 'out' as const
    const payees = new Map<string, string>()
    const categories = new Set<string>()
    for (const { party, category } of rows) {
      if (party && !payees.get(party)) payees.set(party, category)
      if (category) categories.add(category)
    }
    return { currency: last.currency, direction, kind, payees: [...payees], categories: [...categories] }
  }

  preview(change: Change) {
    if (change.command === 'add') return { after: fields(change, this.today) }
    const row = this.db.prepare(`SELECT ${columns} FROM entries WHERE id=? AND version=? AND trashed=?`)
      .get(change.id, change.version, Number(change.command === 'restore'))
    if (!row) throw new Error('That entry has changed or is missing. Reopen it from the ledger to see the latest version.')
    const before = entry(row)
    if (change.command === 'edit' && Object.keys(change).length === 3) throw new Error('Say what to change.')
    return { before, after: fields(change.command === 'edit' ? change : {}, this.today, before) }
  }

  insert(item: Fields, source: string | null = null) {
    const key = id('m')
    this.db.prepare(`INSERT INTO entries(id,version,day,amountMinor,currency,direction,kind,status,category,party,note,source)
      VALUES (?,1,?,?,?,?,?,?,?,?,?,?)`)
      .run(key, item.day, BigInt(item.amountMinor), item.currency, item.direction, item.kind, item.status,
        item.category, item.party, item.note, source)
    return { ...item, id: key, version: 1, trashed: false }
  }

  purge(key: string, version?: number) {
    // The source used for duplicate detection lives on the entry itself.
    const row = this.db.prepare('SELECT version FROM entries WHERE id=? AND trashed=1').get(key)
    if (!row) throw new Error('Move it to Trash first.')
    if (version !== undefined && version !== row.version) throw new Error('This entry changed. Reopen Trash and try again.')
    this.db.prepare("DELETE FROM requests WHERE json_extract(proposal,'$.change.id')=?").run(key)
    this.db.prepare('DELETE FROM entries WHERE id=? AND trashed=1').run(key)
    return { purged: key }
  }

  undoImport(ids: string[]) {
    // Keep an undone import restorable without making the next preview skip it.
    const remove = this.db.prepare(`UPDATE entries SET trashed=1,version=2,source='undone:' || source
      WHERE id=? AND version=1 AND trashed=0 AND source IS NOT NULL`)
    for (const key of ids) {
      if (!remove.run(key).changes)
        throw new Error('An imported entry has changed. Nothing was moved to the trash.')
    }
    return { trashed: ids.length }
  }

  apply(change: Change, { before, after } = this.preview(change)): Entry {
    if (!before) return this.insert(after)
    const trashed = change.command === 'delete'
    this.db.prepare(`UPDATE entries SET version=version+1,trashed=?,day=?,amountMinor=?,currency=?,direction=?,
      kind=?,status=?,category=?,party=?,note=?,
      source=CASE WHEN source LIKE 'undone:%' THEN substr(source,8) ELSE source END WHERE id=?`)
      .run(Number(trashed), after.day, BigInt(after.amountMinor), after.currency, after.direction, after.kind,
        after.status, after.category, after.party, after.note, before.id)
    return { ...after, id: before.id, version: before.version + 1, trashed }
  }

  pending(): Request[] {
    const rows = this.db.prepare(`SELECT r.id, json_extract(proposal,'$.summary') AS summary,
      json_extract(proposal,'$.session') AS session, json_extract(proposal,'$.turn') AS turn,
      json_extract(proposal,'$.change.command') AS action, json_extract(proposal,'$.change.version') AS requested,
      e.version, e.trashed FROM requests r LEFT JOIN entries e ON e.id=json_extract(proposal,'$.change.id')
      ORDER BY r.rowid`).all()
    return rows.map(row => {
      const request: Request = { id: String(row.id), summary: String(row.summary),
        ...(row.session && row.turn ? { session: String(row.session), turn: String(row.turn) } : {}) }
      if (row.action === 'edit' || row.action === 'delete' || row.action === 'restore') {
        if (row.version === null) request.stale = 'This entry is no longer available.'
        else if (row.action === 'restore' && !row.trashed) request.stale = 'This entry was already restored.'
        else if (row.action !== 'restore' && row.trashed) request.stale = 'This entry was moved to the trash.'
        else if (row.version !== row.requested) request.stale = 'This entry has changed.'
      }
      return request
    })
  }

  propose(change: Write, summary: string, snapshot?: string, origin?: Origin) {
    const proposal = JSON.stringify({ change, summary, snapshot, session: origin?.session, turn: origin?.turn })
    // Two identical purchases still need two independent decisions.
    if (change.command !== 'add') {
      const existing = this.db.prepare('SELECT id FROM requests WHERE proposal=?').get(proposal)
      if (existing) return { id: String(existing.id), summary, reused: true }
    }
    const key = id('r')
    this.db.prepare('INSERT INTO requests VALUES (?,?)').run(key, proposal)
    return { id: key, summary }
  }

  take(key: string): Proposal {
    const row = this.db.prepare('DELETE FROM requests WHERE id=? RETURNING proposal').get(key)
    if (!row) throw new Error('That request is no longer waiting for approval.')
    return { id: key, ...JSON.parse(String(row.proposal)) }
  }
}
