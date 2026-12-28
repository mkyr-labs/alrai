import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'
import { now, setClock, withPluginReader } from '@alrai/kit'
import { Memory } from '@alrai/memory'
import { planner } from '@alrai/planner'
import { run } from './run.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-brief-'))
  const original = { ALRAI_HOME: process.env.ALRAI_HOME, ALRAI_NOW: process.env.ALRAI_NOW, TZ: process.env.TZ }
  process.env.ALRAI_HOME = home
  process.env.TZ = 'Europe/Luxembourg'
  delete process.env.ALRAI_NOW
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  setClock(home, '2026-12-27')
  return home
}

test('a brief explains an empty Planner and creates only its own files', async t => {
  const home = fixture(t)
  const page = await run(['brief', 'today'])
  assert.match(page, /Planner has nothing yet/)
  assert.deepEqual(readdirSync(home).sort(), ['.clock', 'brief'])
  assert.equal(readFileSync(join(home, 'brief', '2026-12-27.md'), 'utf8').trimEnd(), page)
})

test('a failed source read still saves the brief and leaves other sections available', async t => {
  const home = fixture(t)
  const page = await withPluginReader(name => {
    if (name === 'planner.list') throw new Error('Unreadable calendar')
    if (name === 'notes.pending') return [{ id: 'n1', summary: 'Save a note' }]
  }, () => run(['brief', 'today']))
  assert.match(page, /## Today\s+Couldn't read Planner\./)
  assert.match(page, /1 change is waiting for your OK\./)
  assert.equal(readFileSync(join(home, 'brief', '2026-12-27.md'), 'utf8').trimEnd(), page)
})

test('the pretend clock changes pages at local midnight and places a reminder on its due day', async t => {
  const home = fixture(t)
  setClock(home, '2026-03-29T21:59:00Z')
  planner(home, { command: 'add', fields: { title: 'Early call', day: '2026-03-30', time: '00:05', reminder: 10 } })
  const today = async () => JSON.parse(await run(['brief', 'today', '--json']))
  const first = await today()
  assert.equal(first.day, '2026-03-29')
  assert.match(first.markdown, /23:55.*Early call/)
  setClock(home, '2026-03-29T22:00:00Z')
  const second = await today()
  assert.equal(second.day, '2026-03-30')
  assert.match(second.markdown, /00:05.*Early call/)
  assert.doesNotMatch(second.markdown, /23:55/)
  assert.deepEqual(JSON.parse(await run(['brief', 'show', first.day, '--json'])), first)
})

function remember(home: string, key: string, text: string) {
  const memory = new Memory(home)
  try {
    memory.remember({ id: 't' + key, session: 'test', at: now(home), user: text, answer: 'OK', links: [] },
      { summary: text, facts: [{ about: 'map:work', key, kind: 'preference', text, quote: text,
        action: 'add', confidence: 1, oldLine: '', replaces: '', reason: 'Posting schedule' }] }, memory.recall(text))
    return memory.facts().find(f => f.text === text)!.id
  } finally { memory.close() }
}

test('building from a real calendar and yesterday’s memory leaves all source files byte-for-byte unchanged', async t => {
  const home = fixture(t)
  const text = 'Send the draft on Fridays.'
  remember(home, 'draft', text)
  planner(home, { command: 'add', fields: { title: 'Review draft', kind: 'todo', day: '2026-12-27' } })
  planner(home, { command: 'propose', change: { command: 'add', fields: { title: 'Buy paper', kind: 'todo' } } })
  setClock(home, '2026-12-28')
  const snapshot = () => {
    const files = new Map<string, Buffer>()
    for (const entry of readdirSync(home, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name)
      const name = relative(home, path)
      if (entry.isFile() && !/^brief[\\/]/.test(name)) files.set(name, readFileSync(path))
    }
    return files
  }
  const before = snapshot()
  const page = await run(['brief', 'today'])
  assert.match(page, /Overdue.*Review draft/)
  assert.match(page, /2 changes/)
  assert.ok(page.includes(text))
  assert.deepEqual(snapshot(), before)
})

test('showing yesterday’s brief removes a forgotten fact from the output and Markdown but keeps other facts', async t => {
  const home = fixture(t)
  const forgotten = 'Review the draft on Tuesdays.'
  const keep = 'Publish on Fridays.'
  const id = remember(home, 'review', forgotten)
  remember(home, 'publish', keep)
  setClock(home, '2026-12-28')
  const path = join(home, 'brief', '2026-12-28.md')
  assert.ok((await run(['brief', 'today'])).includes(forgotten))
  assert.ok(readFileSync(path, 'utf8').includes(forgotten))
  appendFileSync(path, '- My own note.\n')
  setClock(home, '2026-12-29')
  // Opening memory after moving its folder creates a new, empty database.
  const saved = readFileSync(path, 'utf8')
  const folder = join(home, 'memory')
  renameSync(folder, join(home, 'original-memory'))
  await run(['memory', 'show'])
  assert.equal(await run(['brief', 'show', '2026-12-28']), saved.trimEnd())
  assert.equal(readFileSync(path, 'utf8'), saved)
  renameSync(folder, join(home, 'empty-memory'))
  renameSync(join(home, 'original-memory'), folder)
  await run(['memory', 'forget', id])
  const page = await run(['brief', 'show', '2026-12-28'])
  assert.ok(!page.includes(forgotten))
  assert.ok(page.includes(keep))
  assert.ok(page.includes('- My own note.'))
  assert.equal(readFileSync(path, 'utf8').trimEnd(), page)
})
