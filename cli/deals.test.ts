import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setClock } from '@alrai/kit'
import type { Client, ClientDetail, Deal, Group } from '@alrai/deals'
import { run } from './run.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-deals-'))
  const original = { ALRAI_HOME: process.env.ALRAI_HOME, ALRAI_NOW: process.env.ALRAI_NOW }
  process.env.ALRAI_HOME = home
  delete process.env.ALRAI_NOW
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  setClock(home, '2027-01-10')
  return async <T>(...args: string[]): Promise<T> => JSON.parse(await run(['deals', ...args, '--json']))
}

test('two Sams stay separate and an ambiguous name cannot select a client or log an interaction', async t => {
  const go = fixture(t)
  await assert.rejects(go('client-add', ' '), /client name/)
  assert.deepEqual((await go<{ clients: Client[] }>('overview')).clients, [])
  assert.deepEqual(await go('pending'), [])
  const first = await go<Client>('client-add', 'Sam', '--email', 'one@example.invalid')
  const second = await go<Client>('client-add', 'Sam', '--email', 'two@example.invalid')
  assert.notEqual(first.id, second.id)
  await assert.rejects(go('client', 'sam'), /Which client/)
  await assert.rejects(go('log', 'Sam', 'On the phone'), /Which client/)
  await go('log', first.id, 'Call about sponsorship')
  const a = await go<ClientDetail>('client', first.id)
  const b = await go<ClientDetail>('client', second.id)
  assert.equal(a.email, 'one@example.invalid')
  assert.equal(b.email, 'two@example.invalid')
  assert.deepEqual(a.timeline.map(i => i.note), ['Call about sponsorship'])
  assert.deepEqual(b.timeline, [])
})

test('deal values and stage totals stay exact in minor units, separately for each currency', async t => {
  const go = fixture(t)
  const client = await go<Client>('client-add', 'Studio')
  const add = (value: string, currency: string) =>
    go<Deal>('add', 'Sponsor', '--client', client.id, '--value', value, '--currency', currency)
  assert.equal((await add('90071992547409.93', 'usd')).valueMinor, '9007199254740993')
  await add('0.07', 'USD')
  await add('0.29', 'EUR')
  await add('123', 'JPY')
  await add('0.001', 'KWD')
  const moved = await add('10.00', 'USD')
  await go('move', moved.id, 'agreed')
  await assert.rejects(add('1.001', 'USD'), /decimal places/)
  await assert.rejects(add('1.5', 'JPY'), /decimal places/)
  const groups = await go<Group[]>('pipeline')
  assert.deepEqual(groups.find(g => g.stage === 'lead')?.totals, [
    { currency: 'USD', valueMinor: '9007199254741000' }, { currency: 'EUR', valueMinor: '29' },
    { currency: 'JPY', valueMinor: '123' }, { currency: 'KWD', valueMinor: '1' },
  ])
  assert.deepEqual(groups.find(g => g.stage === 'agreed')?.totals, [{ currency: 'USD', valueMinor: '1000' }])
})

test('a client with deals cannot be deleted and both records can be restored from trash', async t => {
  const go = fixture(t)
  const client = await go<Client>('client-add', 'Studio')
  const deal = await go<Deal>('add', 'Sponsorship', '--client', client.id, '--value', '1500.00', '--currency', 'USD')
  const remove = () => go('client-delete', client.id, '--confirm')
  await assert.rejects(remove(), /has deals/)
  const details = () => go<ClientDetail>('client', client.id)
  assert.equal((await details()).deals[0]?.id, deal.id)
  await go('delete', deal.id, '--confirm')
  await remove()
  await assert.rejects(go('restore', deal.id), /Restore the client/)
  await go('restore', client.id)
  await go('restore', deal.id)
  assert.equal((await details()).deals[0]?.id, deal.id)
})
