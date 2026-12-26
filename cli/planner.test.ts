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

test('proposals leave the plan unchanged until approved, and cannot be replayed or overwrite an edit', t => {
  const home = fixture(t)
  const event = planner(home, { command: 'add', fields: { title: 'Call about the shed', day: '2026-12-28', time: '15:00' } })
  const plan = () => planner(home, { command: 'list', from: '2026-12-28', to: '2026-12-29' })
  const propose = (time: string) => planner(home, {
    command: 'propose', change: { command: 'move', id: event.id, day: '2026-12-29', time },
  }).id
  const first = propose('10:00')
  assert.deepEqual(plan(), [event])
  planner(home, { command: 'cancel', id: first })
  assert.throws(() => planner(home, { command: 'approve', id: first }))
  assert.deepEqual(plan(), [event])
  const id = propose('10:00')
  planner(home, { command: 'approve', id })
  assert.deepEqual(plan().map(e => [e.id, e.day, e.time]), [[event.id, '2026-12-29', '10:00']])
  assert.throws(() => planner(home, { command: 'approve', id }))
  const stale = propose('11:00')
  planner(home, { command: 'move', id: event.id, day: '2026-12-30' })
  assert.throws(() => planner(home, { command: 'approve', id: stale }))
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

test('a repeating to-do catches up to the latest due date in one tick', t => {
  const home = fixture(t)
  for (const [repeat, due, next] of [
    ['daily', '2026-12-28', '2026-12-29'],
    ['weekly', '2026-12-24', '2026-12-31'],
    ['monthly', '2026-11-30', '2026-12-31'],
  ] as const) {
    const day = repeat === 'monthly' ? '2026-10-31' : '2026-12-10'
    const { id } = planner(home, { command: 'add', fields: { title: repeat, day, repeat } })
    // Search resolves the next outstanding task. The screen keeps today's tick visible for Undo.
    const dates = () => planner(home, { command: 'search', query: repeat }).filter(item => item.id === id).map(item => item.day)
    assert.deepEqual(dates(), [due])
    planner(home, { command: 'done', id })
    assert.deepEqual(dates(), [next])
  }
})

test('an early, late or undated tick keeps its own local completion day across midnight', t => {
  const home = fixture(t)
  setClock(home, new Date('2026-12-28T23:59:00').toISOString())
  for (const day of ['2026-12-20', '2027-01-03', '']) {
    const { id } = planner(home, { command: 'add', fields: { title: 'Submit report', day } })
    planner(home, { command: 'done', id })
  }
  setClock(home, new Date('2026-12-29T00:01:00').toISOString())
  const tasks = () => planner(home, { command: 'view' }).todos
  assert.deepEqual(tasks().map(t => [t.day, t.doneOn]), [
    ['2026-12-20', '2026-12-28'], ['2027-01-03', '2026-12-28'], ['', '2026-12-28'],
  ])
  const first = tasks()[0]
  assert.ok(first)
  planner(home, { command: 'done', id: first.id, done: false })
  assert.deepEqual(tasks().map(t => t.doneOn), [undefined, '2026-12-28', '2026-12-28'])
})

test('undo reopens exactly the ticked repeat without completing or moving any other date', t => {
  const home = fixture(t)
  const { id } = planner(home, { command: 'add', fields: { title: 'Market open', day: '2026-12-10', repeat: 'daily' } })
  const dates = () => planner(home, { command: 'list', from: '2026-12-27', to: '2026-12-30' })
    .map(({ version, ...item }) => item)
  const before = dates()
  const ticked = planner(home, { command: 'done', id, occurrence: '2026-12-28' })
  const current = planner(home, { command: 'view' }).todos
  assert.deepEqual(current, [ticked])
  planner(home, { command: 'done', id, occurrence: ticked.day, version: ticked.version, done: false })
  assert.deepEqual(dates(), before)
  assert.equal(planner(home, { command: 'view' }).todos[0]?.done, false)
})

test('stopping a repeat keeps earlier dates, exceptions and the chosen final occurrence', t => {
  const home = fixture(t)
  for (const day of [undefined, '2026-12-30']) {
    const title = 'Review ' + (day ?? 'today')
    const { id } = planner(home, { command: 'add', fields: { title, day: '2026-12-22', repeat: 'weekdays' } })
    planner(home, { command: 'done', id, occurrence: '2026-12-23' })
    planner(home, { command: 'delete', id, occurrence: '2026-12-24' })
    planner(home, { command: 'edit', id, occurrence: '2026-12-28', fields: { repeat: 'none', ...(day && { day }) } })
    const items = planner(home, { command: 'list', from: '2026-12-10', to: '2027-01-02' })
    assert.deepEqual(items.filter(e => e.title === title).map(e => [e.day, e.done]), [
      ['2026-12-22', false], ['2026-12-23', true], ['2026-12-25', false], [day ?? '2026-12-28', false],
    ])
  }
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
