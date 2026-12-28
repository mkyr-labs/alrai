import { database, id, now, transaction } from '@alrai/kit'
import { clientFields, DealsError, matchName, text, type Client, type ClientAdd } from './fields.ts'

export function withDeals<T>(home: string, run: (store: Store) => T) {
  try {
    const db = database(home, 'deals/deals.sqlite')
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS clients(
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, deletedAt TEXT,
        name TEXT NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, notes TEXT NOT NULL);`)
      return transaction(db, () => run(new Store(db, now(home))))
    } finally { db.close() }
  } catch (error) {
    if (error instanceof DealsError) throw error
    throw new DealsError('Deals & clients could not finish. Check your data folder and clock, then try again.')
  }
}

class Store {
  private db
  private at

  constructor(db: ReturnType<typeof database>, at: string) {
    this.db = db
    this.at = at
  }

  clients(query = '') {
    const filter = matchName(text(query, 'the client name', 200, true))
    const rows = this.db.prepare('SELECT id,version,name,kind FROM clients WHERE deletedAt IS NULL ORDER BY name COLLATE NOCASE,rowid')
      .all() as unknown as Pick<Client, 'id' | 'version' | 'name' | 'kind'>[]
    return rows.filter(row => matchName(row.name).includes(filter))
  }

  client(reference: string): Client {
    const ref = text(reference, 'the client ID or name').replace(/^deals:/, '')
    let key = ref
    if (!/^c[a-f0-9]{32}$/.test(ref)) {
      const name = matchName(ref)
      const rows = this.clients(ref).filter(row => matchName(row.name) === name || matchName(row.name).startsWith(name + ' '))
      if (rows.length > 1) throw new DealsError('Which client? More than one matches. Run alrai deals clients and use the client ID.')
      key = rows[0]?.id ?? ''
    }
    const row = this.db.prepare('SELECT * FROM clients WHERE id=? AND deletedAt IS NULL').get(key)
    if (!row) throw new DealsError('Client not found. Run alrai deals clients and check the ID.')
    return row as unknown as Client
  }

  addClient(input: ClientAdd) {
    const fields = clientFields(input)
    const key = id('c')
    this.db.prepare('INSERT INTO clients VALUES (?,1,?,?,NULL,?,?,?,?,?)')
      .run(key, this.at, this.at, fields.name, fields.kind, fields.email, fields.phone, fields.notes)
    return this.client(key)
  }
}
