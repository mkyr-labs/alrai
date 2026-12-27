import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '@alrai/kit'

// Raw exchanges stay in chat/*.jsonl. This database owns only derived memories.
export const schema = `
  CREATE TABLE IF NOT EXISTS facts (
    id TEXT PRIMARY KEY, about TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
    source TEXT NOT NULL, turn TEXT NOT NULL, created TEXT NOT NULL, validFrom TEXT NOT NULL,
    validUntil TEXT, replacedBy TEXT, confidence REAL NOT NULL, lastUsed TEXT,
    lastSeen TEXT NOT NULL, days INTEGER DEFAULT 1, explicit INTEGER NOT NULL, profile INTEGER DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS current_fact ON facts(about,key) WHERE validUntil IS NULL;
  CREATE TABLE IF NOT EXISTS suggestions (
    id TEXT PRIMARY KEY, fact TEXT REFERENCES facts(id) ON DELETE CASCADE,
    about TEXT NOT NULL, action TEXT NOT NULL, beforeText TEXT NOT NULL, afterText TEXT NOT NULL,
    reason TEXT NOT NULL, source TEXT NOT NULL, turn TEXT NOT NULL, correction INTEGER NOT NULL,
    mentioned INTEGER DEFAULT 0, status TEXT DEFAULT 'pending'
  );
  CREATE TABLE IF NOT EXISTS summaries (
    turn TEXT PRIMARY KEY, session TEXT NOT NULL, at TEXT NOT NULL, summary TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mentions (
    turn TEXT REFERENCES summaries(turn) ON DELETE CASCADE,
    fact TEXT REFERENCES facts(id) ON DELETE CASCADE, PRIMARY KEY(turn,fact)
  );
  CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`

export function openSchema(db: DatabaseSync) {
  db.exec(schema)
  // Older homes have the same validity columns and no structured values.
  // Never infer historical payments by reparsing old text.
  transaction(db, () => {
    const existing = new Set(db.prepare('PRAGMA table_info(facts)').all().map(row => row.name))
    for (const column of ['amount', 'currency', 'flow', 'person', 'role']) {
      if (!existing.has(column)) db.exec('ALTER TABLE facts ADD COLUMN ' + column + ' TEXT')
    }
  })
}
