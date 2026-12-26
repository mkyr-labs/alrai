import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chat } from '@alrai/assistant'
import { readPage, setClock, writePage } from '@alrai/kit'
import { Memory } from './index.ts'

const pit = 'map:business/clients/pit'

test('a provider cannot announce an unapproved save in a preview, reply or transcript', async t => {
  const { memory, home } = fixture(t)
  let preview = ''
  const reply = await chat(memory, 'I got paid £2,500 by Northwind', 'income', {
    async complete(task) {
      return task === 'chat' ? 'Already recorded. The £2,500 payment was saved as income.'
        : JSON.stringify({ summary: '', facts: [] })
    }
  }, { onReply: text => { preview = text } })
  for (const text of [preview, reply.answer, memory.recent('income')[0]!.answer]) {
    assert.ok(text)
    assert.doesNotMatch(text, /already recorded|saved as income/i)
  }
  assert.equal(memory.suggestions()[0]?.action, 'add')
  assert.equal(readPage(home, memory.suggestions()[0]!.about), undefined)
  const question = await chat(memory, 'Is that on my Map?', 'income', {
    async complete(task) {
      return task === 'chat' ? 'Already recorded. The income has been saved.' : JSON.stringify({ summary: '', facts: [] })
    }
  })
  assert.doesNotMatch(question.answer, /already recorded|been saved/i)
})

test('a future rate preserves both values and selects the one for the requested month', async t => {
  const { memory, home } = fixture(t)
  for (const message of ['Pit pays £1,200 per video', 'Pit pays £1,500 per video from February']) {
    await chat(memory, message, 'rates', {
      async complete(task) {
        return task === 'chat' ? 'OK' : JSON.stringify({ summary: message, facts: [{
          about: pit, key: 'rate', kind: 'detail', text: message, quote: message, confidence: 1,
          action: 'add', reason: 'Rate', replaces: '', oldLine: ''
        }] })
      }
    })
    const change = memory.suggestions()[0]!
    if (message.includes('February')) {
      assert.equal(change.action, 'change')
      assert.match(change.afterText, /1,200.*January.*1,500.*February/i)
    }
    memory.decide(change.id, 'accept')
  }
  const firstRate = (when: string) => memory.recall('What does Pit pay ' + when + '?').facts[0]?.text ?? ''
  assert.match(firstRate('now'), /1,200/)
  assert.match(firstRate('in February'), /1,500/)
  setClock(home, '2026-02-01')
  assert.match(firstRate('now'), /1,500/)
  assert.match(firstRate('in January'), /1,200/)
})

test('spend totals use dated purchases once, exclude rates and separate currencies', async t => {
  const { memory } = fixture(t)
  const messages = ['Bought a light for £45', 'I paid May £400 for editing', 'I spent £340.15 on a lens',
    'I spent $20 on paper', 'I spent £50 on 18 December', 'I got paid £300 by Pit', 'Pit pays £500 per video']
  for (const message of [...messages, 'How much have I spent this month?']) {
    const result = await chat(memory, message, 'money', {
      async complete(task) {
        return task === 'chat' ? '£1,035' : JSON.stringify({ summary: '', facts: [] })
      }
    })
    if (message.startsWith('How')) {
      assert.match(result.answer, /£785\.15/)
      assert.match(result.answer, /\$20/)
      assert.match(result.answer, /lens/)
      assert.doesNotMatch(result.answer, /1,035|£50\b/)
    }
  }
})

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
    reopen(change: () => void) {
      memory.close()
      change()
      memory = new Memory(home)
    },
    remove(folder: string) {
      this.reopen(() => rmSync(join(home, folder), { recursive: true, force: true }))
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

test('a new invoice day after Forget changes the existing Map line even when extracted as an add', async t => {
  const { memory, home } = fixture(t)
  await say(memory, 'Pit wants invoices on the 1st', 'first')
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  memory.forget(memory.facts()[0]!.id)
  assert.equal(readPage(home, pit)!.text, 'Invoices on the 1st\n')
  await say(memory, 'Pit now wants invoices on the 15th', 'second')
  const change = memory.suggestions()[0]!
  assert.equal(change.action, 'change')
  assert.equal(change.beforeText, 'Invoices on the 1st')
  assert.equal(readPage(home, pit)!.text, 'Invoices on the 1st\n')
  memory.decide(change.id, 'accept')
  assert.equal(readPage(home, pit)!.text, 'Invoices on the 15th\n')
})

test('a correction survives a missing bullet, extra spaces and a full stop in the quote', async t => {
  const { memory, home } = fixture(t)
  writePage(home, pit, '- Invoices   on the 1st\nKeep this line')
  await chat(memory, 'Pit now wants invoices on the 20th', 'first', {
    async complete(task) {
      return task === 'chat' ? 'Understood' : JSON.stringify({ summary: 'New date', facts: [{
        about: pit, key: 'invoice-day', kind: 'detail', text: 'Invoices on the 20th',
        quote: 'Pit now wants invoices on the 20th.', confidence: 1, action: 'change',
        reason: 'Client request', replaces: '', oldLine: 'Invoices on the 1st'
      }] })
    }
  })
  const change = memory.suggestions()[0]!
  assert.equal(change?.beforeText, '- Invoices   on the 1st')
  assert.equal(memory.recall('Pit').corrections[0]?.id, change.id)
  memory.decide(change.id, 'accept')
  assert.equal(readPage(home, pit)!.text, '- Invoices on the 20th\nKeep this line')
})

test('forget removes only the targeted fact and its links, preserving unrelated summaries and recent turns', async t => {
  const { memory } = fixture(t)
  await say(memory, 'Pit wants invoices on the 1st', 'first')
  const fact = memory.facts()[0]!
  for (const message of ['Pit needs a logo', 'Pit asked for samples']) {
    await chat(memory, message, 'first', {
      async complete(task) {
        return task === 'chat' ? 'Understood' : JSON.stringify({ summary: message, facts: [], usedFacts: [] })
      }
    })
  }
  memory.forget(fact.id)
  assert.equal(memory.facts(true).length, 0)
  assert.equal(memory.suggestions().length, 0)
  assert.deepEqual(memory.index.links('memory:' + fact.id), [])
  assert.match(memory.episodes()[0]?.summary ?? '', /samples[\s\S]+logo/)
  assert.equal(memory.recent('first').length, 3)
})

test('rebuild skips malformed pages and partial chat lines and recreates a damaged index', async t => {
  const f = fixture(t)
  writePage(f.home, 'business', 'Handwritten')
  await say(f.memory, 'First exchange', 'first')
  f.reopen(() => {
    writeFileSync(join(f.home, 'map', 'broken.md'), '---\nlinks: unquoted\n---\ninvalid')
    appendFileSync(join(f.home, 'chat', 'first.jsonl'), '{"user":')
    writeFileSync(join(f.home, '.index', 'lookup.sqlite'), 'broken')
  })
  f.memory.refresh(true)
  assert.equal(f.memory.index.search('Handwritten')[0]?.address, 'map:business')
  assert.throws(() => writePage(f.home, 'business', 'Invalid [[map:business/]]'))
  assert.equal(readPage(f.home, 'business')!.text, 'Handwritten')
  await say(f.memory, 'Next exchange', 'first')
  assert.deepEqual(f.memory.recent('first').map(t => t.user), ['First exchange', 'Next exchange'])
})

test('accepting a change preserves the other text in a paragraph and the rest of the page', async t => {
  const { memory, home } = fixture(t)
  await say(memory, 'Pit wants invoices on the 1st', 'first')
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const paragraph = 'Keep this. Invoices on the 1st. ' + 'Keep this too. '.repeat(48)
  const original = 'Intro\r\n' + paragraph + '\r\nOutro'
  writePage(home, pit, original)
  await chat(memory, 'Pit now wants invoices on the 20th', 'later', {
    async complete(task) {
      return task === 'chat' ? 'Understood' : JSON.stringify({ summary: 'New date', facts: [{
        about: pit, key: 'invoice-day', kind: 'detail', text: 'Invoices on the 20th',
        quote: 'Pit now wants invoices on the 20th', confidence: 1, action: 'change',
        reason: 'Client request', replaces: memory.facts()[0]!.id, oldLine: paragraph
      }] })
    }
  })
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  assert.equal(readPage(home, pit)!.text, original.replace('1st', '20th'))
})

test('forget excludes shared summaries and linked recent turns from both model requests', async t => {
  const { memory } = fixture(t)
  const secret = 'violet sample'
  await chat(memory, 'Pit chose the violet sample and a logo', 'first', {
    async complete(task) {
      return task === 'chat' ? 'Okay' : JSON.stringify({
        summary: 'Pit chose the violet sample and a logo',
        facts: [secret, 'logo'].map(text => ({
          about: pit, key: text, kind: 'detail', text, quote: text, confidence: 1,
          action: 'none', reason: '', replaces: '', oldLine: ''
        }))
      })
    }
  })
  memory.forget(memory.facts().find(f => f.key === secret)!.id)
  const requests: string[] = []
  await chat(memory, 'What did Pit choose?', 'first', {
    async complete(task, prompt) {
      requests.push(prompt)
      return task === 'chat' ? 'A logo' : JSON.stringify({ summary: 'Logo', facts: [] })
    }
  })
  assert.equal(requests.length, 2)
  for (const prompt of requests) {
    assert.doesNotMatch(prompt, /violet sample/)
    assert.match(prompt, /logo/)
  }
})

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

test('correcting a waiting addition on an existing page leaves one addition with the latest wording', async t => {
  const { memory, home } = fixture(t)
  writePage(home, pit, 'Sports brand.\n')
  await say(memory, 'Invoices on the 1st', 'client')
  await say(memory, 'Invoices on the 15th', 'client')
  const pending = memory.suggestions()
  assert.deepEqual(pending.map(s => [s.action, s.afterText]), [['add', 'Invoices on the 15th']])
  memory.decide(pending[0]!.id, 'accept')
  assert.equal(readPage(home, pit)?.text, 'Sports brand.\nInvoices on the 15th\n')
})

test('approving edited wording updates the same fact, lookup and page together', async t => {
  const { memory, home } = fixture(t)
  await say(memory, 'Invoices on the 1st', 'client')
  const proposal = memory.suggestions()[0]!
  const edited = 'Invoices on the 15th'
  memory.decide(proposal.id, 'accept', edited)
  assert.deepEqual(memory.facts().map(f => [f.id, f.text]), [[proposal.fact, edited]])
  assert.equal(readPage(home, pit)?.text, edited + '\n')
  assert.ok(memory.index.search('15th').some(item => item.address === 'memory:' + proposal.fact))
})
