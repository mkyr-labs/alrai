import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { deals, type Client, type ClientDetail, type ClientRow, type Deal } from '../index.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-deal-proposal-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const propose = (client: string) => deals(home, { command: 'propose',
    change: { command: 'add', title: 'Video', client, value: '2000', currency: 'EUR' } })
  return { home, propose }
}

test('a deal and its new client are saved together, even after a failed approval and retry', t => {
  const { home, propose } = fixture(t)
  const { id } = propose('Nike')
  assert.deepEqual(deals(home, { command: 'clients' }), [])
  const db = new DatabaseSync(join(home, 'deals/deals.sqlite'))
  try {
    db.exec("CREATE TRIGGER failDeal BEFORE INSERT ON deals BEGIN SELECT RAISE(ABORT, 'failed'); END")
    assert.throws(() => deals(home, { command: 'approve', id }))
    assert.deepEqual(deals(home, { command: 'clients' }), [])
    assert.equal(db.prepare('SELECT count(*) AS n FROM deals').get()!.n, 0)
    db.exec('DROP TRIGGER failDeal')
  } finally { db.close() }
  const saved = deals(home, { command: 'approve', id }) as Deal
  const client = deals(home, { command: 'client', id: saved.client }) as ClientDetail
  assert.equal(client.name, 'Nike')
  assert.deepEqual(client.deals.map(d => d.id), [saved.id])
})

test('a matching full name reuses one client and a later match blocks duplicate creation', t => {
  const { home, propose } = fixture(t)
  deals(home, { command: 'client-add', name: 'Nike Studio Europe' })
  const first = propose('Nike Studio')
  const client = deals(home, { command: 'client-add', name: 'NIKE  Studio' }) as Client
  assert.throws(() => deals(home, { command: 'approve', id: first.id }), /client with this name/)
  const { id } = propose('  nike studio  ')
  const saved = deals(home, { command: 'approve', id }) as Deal
  assert.equal(saved.client, client.id)
  assert.equal((deals(home, { command: 'clients' }) as ClientRow[]).length, 2)
})
