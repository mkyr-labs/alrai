import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { deals, type Client, type ClientDetail, type ClientRow, type Deal, type Request } from '../index.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-deal-proposal-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const propose = (client: string, title = 'Video') => deals(home, { command: 'propose',
    change: { command: 'add', title, client, value: '2000', currency: 'EUR' } })
  const pending = () => deals(home, { command: 'pending' }) as Request[]
  const clients = () => deals(home, { command: 'clients' }) as ClientRow[]
  const approve = (id: string) => deals(home, { command: 'approve', id }) as Deal
  return { home, propose, pending, clients, approve }
}

function checkRollback(home: string, id: string) {
  const db = new DatabaseSync(join(home, 'deals/deals.sqlite'))
  try {
    db.exec("CREATE TRIGGER failDeal BEFORE INSERT ON deals BEGIN SELECT RAISE(ABORT, 'failed'); END")
    assert.throws(() => deals(home, { command: 'approve', id }))
    assert.deepEqual(deals(home, { command: 'clients' }), [])
    assert.equal((deals(home, { command: 'pending' }) as Request[])[0]?.id, id)
    assert.equal(db.prepare('SELECT count(*) AS n FROM deals').get()!.n, 0)
    db.exec('DROP TRIGGER failDeal')
  } finally { db.close() }
}

test('a deal and its new client are saved together, even after a failed approval and retry', t => {
  const { home, propose, clients, approve } = fixture(t)
  const { id } = propose('Nike')
  assert.deepEqual(clients(), [])
  checkRollback(home, id)
  const saved = approve(id)
  const client = deals(home, { command: 'client', id: saved.client }) as ClientDetail
  assert.equal(client.name, 'Nike')
  assert.deepEqual(client.deals.map(d => d.id), [saved.id])
})

test('a matching full name reuses one client and a changed proposal needs fresh approval', t => {
  const { home, propose, pending, approve, clients } = fixture(t)
  deals(home, { command: 'client-add', name: 'Nike Studio Europe' })
  const first = propose('Nike Studio')
  const client = deals(home, { command: 'client-add', name: 'NIKE  Studio' }) as Client
  assert.throws(() => approve(first.id))
  const [updated] = pending()
  assert.equal(approve(updated!.id).client, client.id)
  const { id } = propose('  nike studio  ')
  assert.equal(approve(id).client, client.id)
  assert.equal(clients().length, 2)
})

test('approving a deal blocks a duplicate client request and re-offers other deals for that client', t => {
  const { home, propose, pending, approve, clients } = fixture(t)
  const client = deals(home, { command: 'propose', change: { command: 'client-add', name: '  Vans ' } })
  const first = propose('Vans', 'Post 1')
  const second = propose('VANS', 'Post 2')
  const saved = approve(first.id)
  assert.throws(() => approve(client.id))
  assert.throws(() => approve(second.id))
  assert.ok(pending().find(r => r.id === client.id)?.stale)
  const updated = pending().find(r => r.change.command === 'add')!
  assert.equal(approve(updated.id).client, saved.client)
  assert.equal(clients().length, 1)
  const detail = deals(home, { command: 'client', id: saved.client }) as ClientDetail
  assert.equal(detail.deals.length, 2)
})

test('restoring the selected client and saving the deal succeed or roll back together', t => {
  const { home, propose, approve } = fixture(t)
  const client = deals(home, { command: 'client-add', name: 'Ghost', notes: 'Keep my history' }) as Client
  deals(home, { command: 'client-delete', id: client.id, version: client.version })
  const { id } = propose('ghost')
  checkRollback(home, id)
  assert.equal(approve(id).client, client.id)
  assert.deepEqual(deals(home, { command: 'trash' }), [])
  const detail = deals(home, { command: 'client', id: client.id }) as ClientDetail
  assert.equal(detail.notes, 'Keep my history')
  assert.equal(detail.deals.length, 1)
})

test('a client proposal restores the original record with its history and the supplied details', t => {
  const { home, clients, pending } = fixture(t)
  const ghost = deals(home, { command: 'client-add', name: 'Ghost', kind: 'company',
    email: 'previous@example.invalid', notes: 'Original note', followUp: '2027-02-08' }) as Client
  deals(home, { command: 'client-delete', id: ghost.id, version: ghost.version })
  const change = { command: 'client-add', name: '  ghost ', email: 'team@example.invalid',
    phone: '+1 202 555 0145', notes: 'Prefers email' } as const
  const { id } = deals(home, { command: 'propose', change })
  assert.equal(pending()[0]?.stale, undefined)
  assert.deepEqual(clients(), [])
  deals(home, { command: 'approve', id })
  assert.deepEqual(clients().map(c => c.id), [ghost.id])
  assert.deepEqual(deals(home, { command: 'trash' }), [])
  const saved = deals(home, { command: 'client', id: ghost.id }) as ClientDetail
  assert.equal(saved.name, ghost.name)
  assert.equal(saved.kind, ghost.kind)
  assert.equal(saved.followUp, ghost.followUp)
  assert.equal(saved.email, change.email)
  assert.equal(saved.phone, change.phone)
  assert.equal(saved.notes, ghost.notes + '\n' + change.notes)
})
