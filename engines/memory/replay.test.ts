// Block 3. Exact member messages, scripted outputs reconstructed from the log and saved facts.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chat } from '@alrai/assistant'
import { localDay, readPage, setClock, writePage } from '@alrai/kit'
import { Memory } from './index.ts'

function trial(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'memory-replay-'))
  const memory = new Memory(home)
  t.after(() => { memory.close(); rmSync(home, { recursive: true, force: true }) })
  async function send(day: number, message: string, facts: object[], data = {}, draft = 'OK', session = 'work') {
    setClock(home, '2027-03-' + String(day).padStart(2, '0') + 'T09:00:00Z')
    let preview: string | undefined
    let visibleBeforeExtraction = false
    const turn = await chat(memory, message, session, {
      async complete(task) {
        if (task === 'chat') return draft
        visibleBeforeExtraction = !!preview
        return JSON.stringify({ type: facts.length ? 'statement' : 'question', operation: 'remember', facts, ...data })
      }
    }, { onReply: reply => { preview = reply } })
    assert.ok(visibleBeforeExtraction, 'reply must precede extraction')
    return { ...turn, preview: preview! }
  }
  const ask = (message: string, draft = '[INCOME]', data = {}, session = 'exam') =>
    send(15, message, [], { operation: draft === '[EXPENSE]' ? 'expense' : 'income', scope: 'all', ...data }, draft, session)
  return { home, memory, send, ask }
}

function fact(text: string, amount = '', person = '', kind = 'income', when = 'today') {
  return { text, quote: text, amount, kind, person, when, about: 'map:finance/' + (kind === 'expense' ? 'spending' : 'income'),
    key: person || kind, action: 'add' }
}

const spring = 'Nova Athletics paid me 540 GBP for the spring campaign, came in today'
const summer = 'Nova finally paid me today for the summer invoice'
const receipt = 'checked my bank, the nova summer invoice was 300 GBP'
const mic = 'paid 250 GBP for a new mic and camera strap today'
const studio = 'paid the studio 180 EUR for the saturday shoot hire'

test('a refund is no evidence for a price', async t => {
  const { memory, send, ask } = trial(t)
  const refund = 'refunded one guide today, a customer asked for their 25 GBP back'
  await send(9, refund, [fact(refund, '25', '', 'return')])
  assert.equal(memory.suggestions()[0]?.about, 'map:finance/refunds')
  const result = await ask('how much does my workout guide cost?', 'Your workout guide appears to cost £25, based on the refund you issued on 9 March.',
    { operation: 'rate', subject: 'workout guide' })
  for (const text of [result.preview, result.answer]) assert.doesNotMatch(text, /25/)
})

test('a season identifying a campaign or invoice is not a reporting period', async t => {
  const { send, ask } = trial(t)
  await send(2, spring, [fact(spring, '540', 'Nova Athletics')])
  await send(4, summer, [fact(summer, '', 'Nova')])
  const missing = await ask('what did nova pay for the summer invoice?', '[INCOME]', { scope: 'party', subject: 'Nova' })
  assert.doesNotMatch(missing.preview + missing.answer, /540|Which dates/)
  const paid = 'please save it: nova summer invoice, 300 GBP, paid 4 march'
  await send(10, paid, [fact(paid, '300', 'Nova', 'income', '4 march')])
  const both = await ask('which payments came in from nova athletics and on what days?', '[INCOME]{"scope":"party"}')
  assert.match(both.answer, /300/)
  assert.match(both.answer, /540/)
  for (const [question, amount, other] of [['how much did nova pay me for the spring campaign?', '540', '300'],
    ['what did nova pay for the summer invoice and when?', '300', '540']] as const) {
    const result = await ask(question, '[INCOME]{"scope":"party","subject":"nova"}', { scope: 'party', subject: 'Nova' })
    assert.equal(result.preview, result.answer)
    assert.match(result.answer, new RegExp(amount))
    assert.ok(!result.answer.includes(other))
  }
})

test('correcting the date of a corrected payment replaces the originally approved line', async t => {
  const { memory, home, send, ask } = trial(t)
  await send(2, spring, [fact(spring, '540', 'Nova Athletics')])
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const change = 'oops the nova spring payment was 450 not 540. fix it'
  await send(5, change, [{ ...fact(change, '450', 'Nova', 'income', 'spring'), action: 'change', replaces: '1',
    text: 'Nova Athletics paid Lena 450 GBP for the spring campaign.' }], { type: 'correction' })
  await send(5, 'tuesday 2 march', [], { type: 'correction' })
  const proposal = memory.suggestions()[0]!
  assert.equal(proposal.action, 'change')
  memory.decide(proposal.id, 'accept')
  assert.doesNotMatch(readPage(home, proposal.about)!.text, /540/)
  const list = await ask('which payments came in from nova athletics and on what days?', '- 2 March 2027 — £450 for the spring campaign.\n- 4 March 2027 — Summer invoice paid, amount unknown.\n- Date unknown — £540 for the spring campaign.',
    { operation: 'recall' })
  assert.match(list.answer, /450/)
  assert.doesNotMatch(list.preview + list.answer, /540/)
})

test('an amount supplied days later completes the original dated event exactly once', async t => {
  const { memory, send } = trial(t)
  await send(4, summer, [fact(summer, '', 'Nova')])
  await send(10, receipt, [{ ...fact(receipt, '300', 'Nova', 'income', ''), action: 'change', replaces: '1' }], { type: 'correction' })
  const rows = () => memory.facts().map(f => [f.kind, f.amount, f.currency, localDay(f.validFrom)])
  const expected = [['payment', '30000', 'GBP', '2027-03-04']]
  assert.deepEqual(rows(), expected)
  const again = 'please save it: nova summer invoice, 300 GBP, paid 4 march'
  await send(10, again, [fact(again, '300', 'Nova', 'income', '4 march')])
  assert.deepEqual(rows(), expected)
})

test('a new time replaces just the matching clock rule in a Map page', async t => {
  const { home, memory, send } = trial(t)
  const about = 'map:content/schedule'
  writePage(home, about, 'Posts go out at 18:00.\nNo calls before 10:00.')
  const changed = 'change of plan: posts go out at 19:00 from now on, not 18:00. tiktok does better later'
  await send(6, changed, [{ ...fact('posts go out at 19:00 from now on, not 18:00', '', '', 'detail', ''),
    text: 'Posts go out at 19:00.', key: 'post time', about }], { type: 'correction' })
  const s = memory.suggestions()[0]!
  assert.equal(s.beforeText, 'Posts go out at 18:00.')
  memory.decide(s.id, 'accept')
  assert.equal(readPage(home, about)?.text, 'Posts go out at 19:00.\nNo calls before 10:00.')
})

test('specific receipts survive unrelated previous questions and missing topic IDs', async t => {
  const { send, ask } = trial(t)
  await send(6, studio, [fact(studio, '180', 'the studio', 'expense', '')])
  await send(13, mic, [fact(mic, '250', '', 'expense')])
  await ask('how much did i earn in march?')
  for (const session of ['exam', 'exam-recheck']) {
    for (const [q, amount] of [['what did i pay the studio for the saturday shoot?', /€180/], ['how much was the mic and camera strap and what day?', /£250/]] as const) {
      const result = await ask(q, '[EXPENSE]', { scope: 'topic', matches: [] }, session)
      assert.match(result.preview, amount)
      assert.match(result.answer, amount)
    }
  }
})

test('a period overview lists every dated transfer, separating spending and refunds from receipts', async t => {
  const { send, ask } = trial(t)
  const rate = 'glowfit deal: 1200 EUR per sponsored post, 2 posts a month'
  await send(1, rate, [fact(rate, '1200', 'glowfit', 'rate', '')])
  const lights = 'bought 3 LED lights from amazon today, paid 45 for all 3 lights'
  const software = 'paid 40 EUR for the editing software subscription this month'
  const second = 'please save it: nova summer invoice, 300 GBP, paid 4 march'
  for (const [day, text, amount, kind] of [
    [2, spring, '540', 'income'], [3, lights, '45', 'expense'], [6, studio, '180', 'expense'],
    [7, 'glowfit paid me 2400 EUR today for the 2 posts from february', '2400', 'income'], [10, second, '300', 'income'],
    [9, 'refunded one guide today, a customer asked for their 25 GBP back', '25', 'return'], [11, 'paid 60 EUR for a new backdrop today', '60', 'expense'],
    [12, 'glowfit paid me 1400 EUR today for the march reel', '1400', 'income'], [13, mic, '250', 'expense']
  ] as const) {
    await send(day, text, [fact(text, amount, '', kind, text === second ? '4 march' : '')])
    if (text === lights) {
      await send(3, 'what time do my posts go out?', [], { type: 'question', operation: 'recall' })
      await send(3, 'GBP', [fact('GBP', '', '', 'currency')])
    }
  }
  await send(14, software, [fact(software, '40', '', 'expense', 'this month')])
  await send(14, 'today, 14 march', [], { type: 'correction' })
  const overview = await ask('how much did i earn in march?', '[INCOME]{"scope":"all","period":"march"}')
  assert.equal(overview.answer.match(/• 2027-03-/g)?.length, 10)
  assert.match(overview.answer, /2027-03-03 .*£45/)
  assert.match(overview.answer, /2027-03-14 .*€40/)
  assert.match(overview.answer, /Money plugin/)
  assert.match(overview.answer, /backdrop/i)
  assert.match(overview.answer, /Refund/)
  assert.equal(overview.preview, overview.answer)
})

test('thanks do not become facts or Map edits even when labelled as preferences', async t => {
  const { send, memory } = trial(t)
  for (const [day, text, reply] of [[2, 'Thanks, that helps!', "You're welcome, Lena! 😊"],
    [7, 'thanks for keeping track of all that', 'You’re welcome, Lena! 😊'], [12, 'ty you\'re the best', 'Anytime! 🫶']] as const) {
    await send(day, text, [{ ...fact(text, '', '', day === 2 ? 'detail' : 'preference', ''), about: 'map:business' }], {}, reply)
  }
  assert.equal(memory.suggestions().length, 0)
  assert.equal(memory.facts().length, 0)
})
