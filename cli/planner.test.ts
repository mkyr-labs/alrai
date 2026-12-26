import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { planner } from '@alrai/planner'
import { setClock } from '@alrai/kit'
import { run } from './run.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-plan-'))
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
  setClock(home, '2026-12-28')
  return home
}

test('chat requests do not move anything on proposal or cancellation and apply only once on approval', async t => {
  const home = fixture(t)
  await run(['map', 'set', 'map:preferences', 'I prefer calls after 10:00.'])
  const event = planner(home, { command: 'add', fields: { title: 'Call about the shed', day: '2026-12-28', time: '15:00' } })
  const plan = () => planner(home, { command: 'list', from: '2026-12-28', to: '2026-12-29' })
  const ask = async () => {
    await run(['chat', 'Move the shed call to tomorrow morning'], { async complete() { throw Error('Use Planner') } })
    assert.deepEqual(plan(), [event])
    const request = planner(home, { command: 'pending' })[0]!
    assert.equal(request.after?.time, '10:00')
    return request.id
  }
  const first = await ask()
  planner(home, { command: 'cancel', id: first })
  assert.throws(() => planner(home, { command: 'approve', id: first }))
  assert.deepEqual(plan(), [event])
  const id = await ask()
  planner(home, { command: 'approve', id })
  assert.deepEqual(plan().map(e => [e.id, e.day, e.time]), [[event.id, '2026-12-29', '10:00']])
  assert.throws(() => planner(home, { command: 'approve', id }))
  const stale = await run(['chat', 'Move the shed call to tomorrow at 11:00'], { async complete() { throw Error('Use Planner') } })
  assert.match(stale, /11:00/)
  const pending = planner(home, { command: 'pending' })[0]!
  planner(home, { command: 'move', id: event.id, day: '2026-12-30' })
  assert.throws(() => planner(home, { command: 'approve', id: pending.id }))
  assert.equal(planner(home, { command: 'search', query: 'shed' })[0]?.day, '2026-12-30')
})

test('repeats and reminders use the local day across midnight, shorter months and a time-zone change', t => {
  const home = fixture(t)
  for (const repeat of ['daily', 'weekly', 'monthly'] as const) {
    planner(home, { command: 'add', fields: { title: repeat, day: '2026-01-31', time: '00:05', repeat, reminder: 10 } })
  }
  for (const [zone, offset] of [['Europe/Berlin', '+01:00'], ['America/Los_Angeles', '-08:00']] as const) {
    process.env.TZ = zone
    setClock(home, '2026-02-27T23:55:00' + offset)
    assert.equal(planner(home, { command: 'today' }).length, 1)
    assert.deepEqual(planner(home, { command: 'reminders' }).map(e => e.day), Array(3).fill('2026-02-28'))
    setClock(home, '2026-02-28T00:01:00' + offset)
    assert.equal(planner(home, { command: 'today' }).length, 3)
    assert.equal(planner(home, { command: 'reminders', since: '2026-02-27T23:55:00' + offset }).length, 0)
  }
  const march = planner(home, { command: 'list', from: '2026-03-01', to: '2026-03-31' })
  assert.deepEqual(march.filter(e => e.repeat === 'monthly').map(e => e.day), ['2026-03-31'])
})

test('deleting Planner leaves the Map, memory and chat intact', async t => {
  const home = fixture(t)
  const ask = (message: string) => run(['chat', message], {
    async complete(task, prompt) {
      const { context } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
      if (task === 'chat') return context.facts[0]?.text ?? 'OK'
      return JSON.stringify({ summary: message, facts: message.includes('tea') ? [{
        text: message, quote: message, kind: 'preference', about: 'map:preferences', key: 'drink',
        action: 'add', confidence: 1, reason: 'Explicit preference', oldLine: '', replaces: '',
      }] : [] })
    },
  })
  await run(['map', 'set', 'map:notes', 'Blue notebook'])
  await ask('My favourite drink is tea')
  await run(['planner', 'add', 'Lunch', '2026-12-28', '12:00'])
  rmSync(join(home, 'planner'), { recursive: true })
  assert.match(await run(['map', 'show', 'map:notes']), /Blue notebook/)
  assert.match(await run(['memory', 'show']), /tea/)
  assert.match(await ask('My favourite drink?'), /tea/)
  assert.equal(await run(['planner', 'today', '--json']), '[]')
})
