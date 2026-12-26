import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chat } from '@alrai/assistant'
import { readPage, setClock, writePage } from '@alrai/kit'
import { Memory } from './index.ts'

const pit = 'map:business/clients/pit'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-test-'))
  setClock(home, '2026-01-01')
  let memory = new Memory(home)
  t.after(() => {
    memory.close()
    rmSync(home, { recursive: true, force: true })
  })
  return {
    home, get memory() { return memory },
    remove(folder: string) {
      memory.close()
      rmSync(join(home, folder), { recursive: true, force: true })
      memory = new Memory(home)
    }
  }
}

// Supply only the model's extraction. Questions are answered from retrieved context.
async function say(memory: Memory, message: string, session: string) {
  return chat(memory, message, session, {
    async complete(task, prompt) {
      const { context } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
      const previous = context.facts[0]
      if (task === 'chat') return previous?.text ?? 'OK'
      const day = message.match(/\d+(?:st|th)/)?.[0]
      return JSON.stringify({ summary: message, facts: day ? [{
        about: pit, key: 'invoice-day', kind: 'detail', text: 'Invoices on the ' + day,
        quote: message, confidence: 1, action: previous ? 'change' : 'add',
        reason: 'Client request', replaces: previous?.id ?? '', oldLine: previous?.text ?? ''
      }] : [] })
    }
  })
}

test('rebuilding from source restores the same results, hand edits and backlinks', async t => {
  const f = fixture(t)
  await say(f.memory, 'My client Pit wants invoices on the 1st', 'first')
  f.memory.decide(f.memory.suggestions()[0]!.id, 'accept')
  const page = readPage(f.home, pit)!
  writeFileSync(join(f.home, page.file), page.header + page.text + 'Handwritten [[map:business]]')
  f.memory.refresh()
  const before = f.memory.index.search('Pit handwritten')
  assert.ok(before.some(r => r.address === pit && r.text.includes('Handwritten')))
  const links = f.memory.index.links('map:business')
  assert.ok(links.some(l => l.address === pit))
  f.remove('.index')
  f.memory.refresh(true)
  assert.deepEqual(f.memory.index.search('Pit handwritten'), before)
  assert.deepEqual(f.memory.index.links('map:business'), links)
})

test('explicit correction wins once stated and preserves both Map approval and fact history', async t => {
  const { memory, home } = fixture(t)
  await say(memory, 'My client Pit wants invoices on the 1st', 'first')
  assert.equal(readPage(home, pit), undefined)
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  setClock(home, '2026-01-11')
  assert.match((await say(memory, 'When does Pit want invoices?', 'second')).answer, /1st/)
  await say(memory, 'Pit now wants them on the 15th', 'second')
  assert.match(readPage(home, pit)!.text, /1st/)
  const [current, old] = memory.facts(true)
  assert.equal(old!.replacedBy, current!.id)
  assert.equal(old!.validUntil, current!.validFrom)
  assert.match(old!.text, /1st/)
  assert.doesNotMatch(JSON.stringify(memory.recall('Pit invoices')), /1st/)
  const first = await say(memory, 'When does Pit want invoices?', 'third')
  assert.match(first.answer, /^Invoices on the 15th.*\n.*1st/)
  assert.equal((await say(memory, 'When does Pit want invoices?', 'fourth')).answer, 'Invoices on the 15th')
  const change = memory.suggestions()[0]!
  assert.equal(change.action, 'change')
  writePage(home, pit, 'Updated by hand')
  assert.throws(() => memory.decide(change.id, 'accept'), /Page changed/)
  assert.equal(readPage(home, pit)!.text, 'Updated by hand')
  writePage(home, pit, 'Invoices on the 1st\nKeep this line')
  memory.decide(change.id, 'accept')
  assert.equal(readPage(home, pit)!.text, 'Invoices on the 15th\nKeep this line')
  assert.deepEqual(memory.recall('Pit').corrections, [])
})

test('deleting one data folder leaves independent owners intact and marks missing links', async t => {
  const f = fixture(t)
  await say(f.memory, 'Pit wants invoices on the 1st', 'first')
  f.memory.decide(f.memory.suggestions()[0]!.id, 'accept')
  const fact = f.memory.facts()[0]!
  f.remove('chat')
  assert.equal(f.memory.index.links('memory:' + fact.id).find(l => l.address === 'chat:first')?.missing, true)
  assert.match(readPage(f.home, pit)!.text, /1st/)
  assert.equal(f.memory.recall('Pit').facts[0]?.id, fact.id)
  f.remove('map')
  assert.equal(f.memory.index.links('memory:' + fact.id).find(l => l.address === pit)?.missing, true)
  assert.equal(f.memory.facts()[0]?.id, fact.id)
  writePage(f.home, 'business', 'Fresh page')
  f.remove('memory')
  assert.deepEqual(f.memory.facts(), [])
  assert.equal(f.memory.index.search('Fresh')[0]?.address, 'map:business')
})
