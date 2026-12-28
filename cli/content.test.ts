import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { content } from '@alrai/content'
import { setClock } from '@alrai/kit'
import { run } from './run.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-content-'))
  const original = { ALRAI_HOME: process.env.ALRAI_HOME, ALRAI_NOW: process.env.ALRAI_NOW, TZ: process.env.TZ }
  process.env.ALRAI_HOME = home
  delete process.env.ALRAI_NOW
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  setClock(home, '2027-01-31')
  function develop(title: string) {
    const { id } = content(home, { command: 'idea', title })
    return content(home, { command: 'develop', id, format: 'short-video', platform: 'tiktok' })
  }
  return { home, develop }
}

test('the calendar moves from the planned day to the local posting day across Sunday and month end', t => {
  const { home, develop } = fixture(t)
  process.env.TZ = 'America/Los_Angeles'
  setClock(home, '2027-02-01T07:59:00Z')
  const { id } = develop('Sunday recap')
  const next = develop('Monday preview')
  content(home, { command: 'schedule', id, day: '2027-01-31', platform: 'youtube' })
  content(home, { command: 'schedule', id: next.id, day: '2027-02-01' })
  const week = () => content(home, { command: 'calendar', period: 'week' })
  const month = () => content(home, { command: 'calendar', period: 'month', platform: 'YouTube' })
  assert.deepEqual(week().pieces.map(p => [p.id, p.day]), [[id, '2027-01-31']])
  assert.equal(month().from, '2027-01-01')
  setClock(home, '2027-02-01T08:01:00Z')
  assert.deepEqual(week().pieces.map(p => p.id), [next.id])
  assert.deepEqual(month().pieces, [])
  const request = content(home, { command: 'propose', change: { command: 'posted', id, link: 'https://example.org/recap' } })
  setClock(home, '2027-02-02T08:01:00Z')
  const posted = content(home, { command: 'approve', id: request.id })
  assert.deepEqual(month().pieces.map(p => [p.id, p.plannedDay, p.day]), [[id, '2027-01-31', '2027-02-01']])
  assert.deepEqual(content(home, { command: 'calendar', day: '2027-01-31' }).pieces, [])
  const undo = content(home, { command: 'propose', change: { command: 'stage', id, version: posted.version, stage: 'ready' } })
  const restored = content(home, { command: 'approve', id: undo.id })
  assert.deepEqual([restored.stage, restored.postedDay, restored.link, restored.plannedDay], ['ready', null, null, null])
  assert.deepEqual(month().pieces, [])
  assert.deepEqual(content(home, { command: 'calendar', day: '2027-01-31' }).pieces, [])
})

test('old CLI and approval versions cannot overwrite a newer script or an external edit', async t => {
  const { home, develop } = fixture(t)
  const { id } = develop('Opening lines')
  const draft = join(home, 'content', 'draft.md')
  const read = () => content(home, { command: 'script', id })
  const { version, scriptPath } = read()
  writeFileSync(draft, 'First line\r\n')
  await run(['content', 'script-write', id, '--file', draft])
  writeFileSync(draft, 'Old draft')
  await assert.rejects(run(['content', 'script-write', id, '--file', draft, '--version', version]), /changed/)
  assert.equal(read().text, 'First line\r\n')
  const replacement = content(home, { command: 'script-write', id, version: read().version, text: 'Second line' })
  const copy = join(home, 'content', 'scripts', 'previous', `opening-lines-${id}-v3.md`)
  assert.equal(readFileSync(copy, 'utf8'), 'First line\r\n')
  assert.equal(read().text, 'Second line')
  assert.equal(join(home, replacement.previousScriptPath!), copy)
  const request = content(home, { command: 'propose', change: {
    command: 'script-write', id, version: read().version, text: 'Replace me',
  } })
  const pending = () => content(home, { command: 'pending' }).find(item => item.id === request.id)
  assert.equal(pending()?.stale, undefined)
  writeFileSync(join(home, scriptPath), 'Edited outside Alrai')
  assert.ok(pending()?.stale)
  assert.throws(() => content(home, { command: 'approve', id: request.id }), /changed/)
  assert.equal(read().text, 'Edited outside Alrai')
  assert.equal(content(home, { command: 'cancel', id: request.id }).cancelled, request.id)
})

test('trash and restore keep the exact script even with a second piece of the same name', t => {
  const { home, develop } = fixture(t)
  const { id } = develop('A better hook')
  const { version, scriptPath } = content(home, { command: 'script', id })
  const text = '# Title\n\nWhat if…\n'
  const saved = content(home, { command: 'script-write', id, version, text })
  const deleted = content(home, { command: 'delete', id, version: saved.version })
  assert.deepEqual(content(home, { command: 'pieces' }), [])
  assert.deepEqual(content(home, { command: 'trash' }), [deleted])
  develop('A better hook')
  assert.equal(readFileSync(join(home, scriptPath), 'utf8'), text)
  content(home, { command: 'restore', id, version: deleted.version })
  assert.equal(content(home, { command: 'script', id }).text, text)
})
