import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, type TestContext } from 'node:test'
import { Memory } from './index.ts'

// Build the empty SQLite and full-text schemas once per replay file.
// Each case gets independent databases, Map pages and chat logs.
const blank = mkdtempSync(join(tmpdir(), 'memory-blank-'))
after(() => rmSync(blank, { recursive: true, force: true }))
new Memory(blank).close()

export function replayHome(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'memory-replay-'))
  cpSync(blank, home, { recursive: true })
  const memory = new Memory(home)
  t.after(() => { memory.close(); rmSync(home, { recursive: true, force: true }) })
  for (const db of [memory.db, memory.index.db]) db.exec('PRAGMA synchronous=OFF; PRAGMA journal_mode=MEMORY')
  return { home, memory }
}
