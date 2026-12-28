import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { notes, type Note } from '@alrai/notes'
import { run } from './run.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-notes-'))
  const original = { ALRAI_HOME: process.env.ALRAI_HOME, ALRAI_NOW: process.env.ALRAI_NOW }
  process.env.ALRAI_HOME = home
  process.env.ALRAI_NOW = '2026-12-28T08:30:00Z'
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

test('only confirmed Trash purges remove the note, search index and queued restore', async t => {
  const home = fixture(t)
  const { id } = notes(home, { command: 'add', title: 'Sponsor call' })
  const purge = (...flags: string[]) => run(['notes', 'purge', id, ...flags])
  await assert.rejects(purge('--yes'), /Move it to Trash first/)
  const trashed = notes(home, { command: 'delete', id })
  notes(home, { command: 'list', trash: true })
  const restore = { command: 'restore', id, version: trashed.version } as const
  const request = notes(home, { command: 'propose', change: restore })
  await assert.rejects(purge(), /--yes/)
  assert.equal(await purge('--yes'), 'Deleted for good.')
  assert.equal(existsSync(join(home, trashed.file)), false)
  const db = new DatabaseSync(join(home, 'notes/notes.sqlite'), { readOnly: true })
  try { assert.equal(db.prepare('SELECT 1 FROM notes WHERE file=?').get(trashed.file), undefined) }
  finally { db.close() }
  assert.deepEqual(notes(home, { command: 'search', query: 'Sponsor', trash: true }), [])
  assert.throws(() => notes(home, restore))
  assert.throws(() => notes(home, { command: 'approve', id: request.id }))
})

test('purge clears deleted text from SQLite and its log even with a second connection open', t => {
  const home = fixture(t)
  const title = 'private-4fe186c9-8aac-4213-a92a-32aab1b520ad'
  const { id } = notes(home, { command: 'add', title })
  const file = join(home, 'notes/notes.sqlite')
  const containsTitle = (suffix = '') => existsSync(file + suffix) && readFileSync(file + suffix).includes(title)
  const db = new DatabaseSync(file)
  try {
    notes(home, { command: 'list' })
    assert(containsTitle())
    db.exec('PRAGMA journal_mode=WAL; SELECT count(*) FROM notes')
    notes(home, { command: 'delete', id })
    notes(home, { command: 'list', trash: true })
    assert(containsTitle('-wal'))
    notes(home, { command: 'purge', id })
    for (const suffix of ['', '-wal', '-journal']) assert.equal(containsTitle(suffix), false, file + suffix)
  } finally { db.close() }
})

test('list and search pick up a hand edit and rebuild the same notes from Markdown', async t => {
  const home = fixture(t)
  const cli = async (...args: string[]) => JSON.parse(await run(['notes', ...args, '--json']))
  const note: Note = await cli('add', 'Sponsor call', '--text', 'Send quote', '--tag', 'deals')
  const file = join(home, note.file)
  await cli('list')
  const raw = readFileSync(file, 'utf8').replace('Sponsor call', 'Partner call').replace('quote', 'rates').replace('deals', 'sales')
  writeFileSync(file, '\uFEFF' + raw.replaceAll('\n', '\r\n'))
  const list = await cli('list', '--tag', 'sales')
  assert.equal(list[0].title, 'Partner call')
  assert.notEqual(list[0].version, note.version)
  assert.deepEqual(await cli('search', 'partner rates SALES'), list)
  assert.deepEqual(await cli('search', 'quote'), [])
  unlinkSync(join(home, 'notes', 'notes.sqlite'))
  assert.deepEqual(await cli('list'), list)
  assert.deepEqual(await cli('search', 'rates'), list)
  assert.equal((await cli('read', note.id)).text, 'Send rates')

  for (const [value, expected] of [['[sales, ideas]', ['sales', 'ideas']], ['sales, ideas', ['sales', 'ideas']],
    ['sales', ['sales']], ['', []]] as const) {
    writeFileSync(file, raw.replace('["sales"]', value))
    assert.deepEqual((await cli('list'))[0].tags, expected)
  }
  const broken = raw.replace('pinned: false', 'pinned: yes')
  writeFileSync(file, broken)
  const [result] = await cli('list')
  assert.equal(result.title, note.id + '.md')
  assert.match(result.problem, /Check the header/)
  assert.deepEqual(await cli('search', 'rates'), [result])
  assert.equal(readFileSync(file, 'utf8'), broken)

  const ansi = Buffer.from('Caf\xe9 \x96 \x805', 'latin1')
  const utf16 = Buffer.from('\uFEFFCafé – €5', 'utf16le')
  for (const original of [utf16, Buffer.from(utf16).swap16(), ansi]) {
    writeFileSync(file, original)
    assert.equal((await cli('search', 'Café'))[0].preview, 'Café – €5')
    assert.deepEqual(readFileSync(file), original)
    await cli('pin', note.id)
    const pinned = readFileSync(file)
    const body = original === ansi ? original : original.subarray(2)
    assert.deepEqual(pinned.subarray(-body.length), body)
    assert.equal((await cli('read', note.id)).pinned, true)
  }
  await cli('tag', note.id, '💡')
  const upgraded = readFileSync(file, 'utf8')
  assert.ok(upgraded.includes('💡') && upgraded.endsWith('Café – €5'))
})

test('old edits, appends and approvals cannot overwrite newer text', async t => {
  const home = fixture(t)
  const { id, version, file } = notes(home, { command: 'add', title: 'Pitch', text: 'First draft' })
  const change = { command: 'edit', id, version, text: 'Old revision' } as const
  const request = notes(home, { command: 'propose', change })
  const path = join(home, file)
  const newer = readFileSync(path, 'utf8').replace('First draft', 'Final draft')
  writeFileSync(path, newer)
  await assert.rejects(run(['notes', 'edit', id, '--version', version, '--text', change.text]), /note changed/)
  await assert.rejects(run(['notes', 'append', id, change.text, '--version', version]), /note changed/)
  assert.throws(() => notes(home, { command: 'approve', id: request.id }), /note changed/)
  assert.equal(readFileSync(path, 'utf8'), newer)
})

test('delete and restore move the exact file, including hand-edited formatting', async t => {
  const home = fixture(t)
  const note = notes(home, { command: 'add', title: 'Meeting', text: '## Ideas\n\n- One  \n- Two', tags: ['ideas'] })
  const file = join(home, note.file)
  writeFileSync(file, '\uFEFF' + readFileSync(file, 'utf8').replaceAll('\n', '\r\n'))
  const bytes = readFileSync(file)
  const before = notes(home, { command: 'read', id: note.id })
  await run(['notes', 'delete', note.id, '--confirm'])
  assert.deepEqual(notes(home, { command: 'list' }), [])
  assert.deepEqual(readFileSync(join(home, 'notes', '.trash', note.id + '.md')), bytes)
  assert.deepEqual(JSON.parse(await run(['notes', 'restore', note.id, '--json'])), before)
  assert.deepEqual(readFileSync(file), bytes)
  assert.deepEqual(notes(home, { command: 'list', trash: true }), [])
})
