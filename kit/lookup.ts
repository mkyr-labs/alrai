import { rmSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { address, database, pathIn, transaction } from './files.ts'

export interface Item {
  address: string
  title: string
  text: string
  file: string
  links: string[]
}

export function terms(text: string) {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu))].slice(0, 64)
}

// A future meaning search can contribute more addresses here without owning any data.
export type Related = (question: string) => string[]

const cache = '.index/lookup.sqlite'

function openIndex(home: string, retry = true): DatabaseSync {
  let db: DatabaseSync | undefined
  let damaged = false
  try {
    db = database(home, cache)
    damaged = db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok'
    if (damaged) throw new Error('Damaged lookup index.')
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS items USING fts5(address, title, text, file UNINDEXED, links UNINDEXED);
      CREATE TABLE IF NOT EXISTS edges (src TEXT, dst TEXT, PRIMARY KEY(src,dst));
      CREATE INDEX IF NOT EXISTS incoming ON edges(dst);
      INSERT INTO items(items) VALUES('integrity-check');
    `)
    return db
  } catch (error) {
    db?.close()
    // Only the disposable index can be recreated. Leave busy or inaccessible files alone.
    const code = (error as { errcode?: number }).errcode
    if (!retry || (!damaged && (!code || ![11, 26].includes(code & 255)))) throw error
    console.warn('The lookup index was damaged. Rebuilding it from the original files.')
    for (const suffix of ['', '-journal', '-shm', '-wal']) rmSync(pathIn(home, cache + suffix), { force: true })
    return openIndex(home, false)
  }
}

export class Lookup {
  readonly db: DatabaseSync

  constructor(home: string) {
    this.db = openIndex(home)
  }

  sync(items: Item[], rebuild = false) {
    transaction(this.db, () => {
      if (rebuild) this.db.exec('DELETE FROM items; DELETE FROM edges')
      const previous = new Map(this.db.prepare('SELECT * FROM items').all().map(row => [row.address, row]))
      const remove = (addr: string) => {
        this.db.prepare('DELETE FROM items WHERE address = ?').run(addr)
        this.db.prepare('DELETE FROM edges WHERE src = ?').run(addr)
      }
      const insert = this.db.prepare('INSERT INTO items VALUES (?,?,?,?,?)')
      const edge = this.db.prepare('INSERT OR IGNORE INTO edges VALUES (?,?)')
      for (const { address: addr, title, text, file, links } of items) {
        try {
          address(addr)
          links.forEach(address)
        } catch {
          console.warn('Skipped an item with an invalid address or link in ' + file)
          continue
        }
        const old = previous.get(addr)
        previous.delete(addr)
        const encoded = JSON.stringify(links)
        if (old && old.title === title && old.text === text && old.file === file && old.links === encoded) continue
        if (old) remove(addr)
        insert.run(addr, title, text, file, encoded)
        for (const dst of links) edge.run(addr, dst)
      }
      for (const addr of previous.keys()) remove(String(addr))
    })
  }

  search(query: string, limit = 30): Item[] {
    const match = terms(query).map(token => '"' + token + '"*').join(' OR ')
    if (!match) return []
    const rows = this.db.prepare(`SELECT * FROM items WHERE items MATCH ?
      ORDER BY bm25(items, 3, 5, 1), address LIMIT ?`).all(match, limit)
    return rows.map(row => ({ ...row, links: JSON.parse(String(row.links)) }) as Item)
  }

  // Recall needs only addresses. Reading titles from the full-text
  // index for every neighbor is expensive on a page with many links.
  linkedAddresses(addresses: string[]) {
    const rows = this.db.prepare(`WITH targets AS (SELECT value FROM json_each(?))
      SELECT dst AS address FROM edges WHERE src IN targets
      UNION SELECT src FROM edges WHERE dst IN targets`).all(JSON.stringify(addresses))
    return new Set(rows.map(row => String(row.address)))
  }

  links(addr: string) {
    return this.db.prepare(`
      WITH neighbors(id) AS (SELECT dst FROM edges WHERE src=? UNION SELECT src FROM edges WHERE dst=?)
      SELECT id AS address, title FROM neighbors LEFT JOIN items ON items.address=id ORDER BY id
    `).all(address(addr), addr).map(row => ({ address: String(row.address), title: row.title ?? '(missing)', missing: row.title === null }))
  }

  close() {
    this.db.close()
  }
}
