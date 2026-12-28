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

test('a deal satisfies a waiting name-only client request and repeating it queues nothing', t => {
  const { home, propose, pending, approve } = fixture(t)
  const addNike = () => deals(home, { command: 'propose', change: { command: 'client-add', name: ' nike ' } })
  const waiting = addNike()
  approve(propose('Nike').id)
  assert.deepEqual(pending(), [])
  assert.throws(() => approve(waiting.id), /no longer waiting/)
  assert.throws(addNike, { message: 'Nike is already a client. Nothing to change.' })
  assert.deepEqual(pending(), [])
})

test('approving a deal re-offers client details and other deals for the same client', t => {
  const { home, propose, pending, approve, clients } = fixture(t)
  const client = deals(home, { command: 'propose', change: { command: 'client-add', name: '  Vans ', email: 'v@vans.test' } })
  const first = propose('Vans', 'Post 1')
  const second = propose('VANS', 'Post 2')
  const saved = approve(first.id)
  assert.throws(() => approve(client.id))
  assert.throws(() => approve(second.id))
  const update = pending().find(r => r.change.command === 'client-edit')!
  assert.equal(update.summary, 'Update client Vans · Email (none) → v@vans.test')
  deals(home, { command: 'approve', id: update.id })
  const updated = pending().find(r => r.change.command === 'add')!
  assert.equal(approve(updated.id).client, saved.client)
  assert.equal(clients().length, 1)
  const detail = deals(home, { command: 'client', id: saved.client }) as ClientDetail
  assert.equal(detail.email, 'v@vans.test')
  assert.equal(detail.deals.length, 2)
})

test('chat updates an exact existing client without duplicating it or dropping saved details', t => {
  const { home, clients, pending } = fixture(t)
  const vans = deals(home, { command: 'client-add', name: 'Vans Studio', email: 'old@vans.test',
    phone: '123', notes: 'Original note', kind: 'company', followUp: '2027-01-15' }) as Client
  const { id } = deals(home, { command: 'propose', change: {
    command: 'client-add', name: '  VANS   studio ', email: 'v@vans.test', notes: 'Prefers calls' } })
  assert.equal(pending()[0]?.summary, 'Update client Vans Studio · Email old@vans.test → v@vans.test · Add note: Prefers calls')
  deals(home, { command: 'approve', id })
  assert.deepEqual(clients().map(c => c.id), [vans.id])
  const saved = deals(home, { command: 'client', id: vans.id }) as ClientDetail
  assert.equal(saved.name, vans.name)
  assert.equal(saved.email, 'v@vans.test')
  assert.equal(saved.notes, 'Original note\nPrefers calls')
  assert.equal(saved.kind, vans.kind)
  assert.equal(saved.phone, vans.phone)
  assert.equal(saved.followUp, vans.followUp)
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

test('the restore preview shows each replacement and distinguishes the note being appended', t => {
  const { home, pending } = fixture(t)
  const ghost = deals(home, { command: 'client-add', name: 'Ghost', kind: 'person', email: 'old@ghost.test',
    phone: '111', notes: 'Keep this', followUp: '2027-01-15' }) as Client
  deals(home, { command: 'client-delete', id: ghost.id, version: ghost.version })
  deals(home, { command: 'propose', change: { command: 'client-add', name: 'Ghost', kind: 'company',
    email: 'new@ghost.test', phone: '222', notes: 'Prefers calls', followUp: '2027-02-15' } })
  const summary = pending()[0]!.summary
  assert.match(summary, /Type Person → Company/)
  assert.match(summary, /Email old@ghost\.test → new@ghost\.test/)
  assert.match(summary, /Phone 111 → 222/)
  assert.match(summary, /Follow-up Fri, Jan 15(, 2027)? → Mon, Feb 15(, 2027)?/)
  assert.match(summary, /Add note: Prefers calls/)
})
