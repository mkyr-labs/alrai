import type { DatabaseSync } from 'node:sqlite'
import { address, database, transaction } from './files.ts'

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

export class Lookup {
  readonly db: DatabaseSync

  constructor(home: string) {
    this.db = database(home, '.index/lookup.sqlite')
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS items USING fts5(address, title, text, file UNINDEXED, links UNINDEXED);
      CREATE TABLE IF NOT EXISTS edges (src TEXT, dst TEXT, PRIMARY KEY(src,dst));
      CREATE INDEX IF NOT EXISTS incoming ON edges(dst);
    `)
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
        address(addr)
        const old = previous.get(addr)
        previous.delete(addr)
        const encoded = JSON.stringify(links)
        if (old && old.title === title && old.text === text && old.file === file && old.links === encoded) continue
        if (old) remove(addr)
        insert.run(addr, title, text, file, encoded)
        for (const dst of links) edge.run(addr, address(dst))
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
