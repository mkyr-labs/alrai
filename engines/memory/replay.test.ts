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

// Review regressions. None of these rely on a particular member or Map layout.
test('debts, budgets and returned money remain valid answers', async t => {
  const { send, ask } = trial(t)
  for (const [kind, text, amount, question, answer] of [
    ['unpaid', 'Vale owes me £200 for the logo', '200', 'Who owes me money?', 'Vale owes you £200.'],
    ['event', 'The retreat budget is €800', '800', 'What is my retreat budget?', 'The retreat budget is €800.'],
    ['return', 'I gave a buyer $30 back for the prints today', '30', 'How much did the buyer get back?', 'The buyer got $30 back.']
  ] as const) {
    await send(2, text, [fact(text, amount, '', kind)])
    const result = await ask(question, answer, { operation: 'recall' })
    assert.deepEqual([result.preview, result.answer], [answer, answer])
  }
})

test('price lookups use Map entries, item words and dated rates without overriding a supported answer', async t => {
  const { home, memory, send, ask } = trial(t)
  writePage(home, 'map:work/prices', 'Print set: £29\nCoaching call: £80 per hour')
  const price = (subject: string) => '[PRICE]' + JSON.stringify({ scope: 'topic', subject })
  const q = 'How much is my print set?'
  const supported = await ask(q, 'The print set costs £29.', { operation: 'rate', subject: 'print set' })
  assert.equal(supported.answer, supported.preview)
  assert.match((await ask(q, price('print set'))).answer, /£29/)
  assert.match((await ask('What do I charge for coaching calls?', price('coaching calls'))).answer, /£80/)
  for (const [key, amount] of [['poster', '500'], ['label', '200']] as const) {
    const text = 'Acorn pays ' + amount + ' EUR per ' + key
    await send(3, text, [{ ...fact(text, amount, 'Acorn', 'rate', ''), key }])
  }
  const both = await ask('What are my prices?', '[PRICE]{"scope":"all"}')
  for (const n of ['29', '80', '500', '200']) assert.ok(both.answer.includes(n))
  const one = await ask('What does Acorn pay per label?', '[PRICE]{"scope":"party","subject":"Acorn","matches":["1","2"]}')
  assert.match(one.answer, /200/)
  assert.doesNotMatch(one.answer, /500/)
  const topic = 'My preset costs £36'
  await send(4, topic, [fact(topic, '36', '', 'rate', '')])
  assert.match((await ask('How much are my presets?', price('presets'))).answer, /36/)
  assert.doesNotMatch((await ask('What should I charge for a workshop?', '[PRICE]')).answer, /confirmed price|£29/)
  assert.equal(memory.facts().length, 3)
})

test('client-wide questions keep every receipt despite current-month wording and other events', async t => {
  const { send, ask } = trial(t)
  for (const [day, text, amount] of [[3, 'Beacon paid me €650 today', '650'],
    [5, "Beacon paid me €300 today for this month’s banner", '300'], [7, 'Got €90 from Beacon today', '90']] as const) {
    await send(day, text, [fact(text, amount, 'Beacon')])
  }
  const question = 'What has Beacon paid me this month?'
  const list = async () => (await ask(question, '[INCOME]{"scope":"party","subject":"Beacon","period":"this month"}')).answer
  assert.deepEqual((await list()).match(/€\d+/g), ['€90', '€300', '€650'])
  await send(9, 'Signed the agreement Beacon sent this month', [fact('Signed the agreement Beacon sent this month', '', 'Beacon', 'event')])
  assert.deepEqual((await list()).match(/€\d+/g), ['€90', '€300', '€650'])
})

test('only the identified open item gets a later amount, a fresh payment keeps its own date', async t => {
  const { send, memory } = trial(t)
  for (const [day, job] of [[2, 'logo'], [4, 'banner']] as const) {
    const text = 'Larch paid me today for the ' + job + ' project'
    await send(day, text, [fact(text, '', 'Larch')])
  }
  const detail = 'The Larch banner project payment was 700 USD'
  await send(8, detail, [fact(detail, '700', 'Larch', 'income', '')])
  const fresh = 'Larch just paid me 300 USD for the packaging project'
  await send(12, fresh, [fact(fresh, '300', 'Larch', 'income', '')])
  assert.deepEqual(memory.facts().map(f => [f.kind, f.amount, localDay(f.validFrom)]),
    [['payment', '30000', '2027-03-12'], ['payment', '70000', '2027-03-04'], ['event', null, '2027-03-02']])
})

const schedule = (text: string, quote = text, key = 'time') => ({
  ...fact(quote, '', '', 'detail', ''), text, about: 'map:work/hours', key
})

test('two different schedule rules survive the proposal and its approval', async t => {
  const { send, memory, home } = trial(t)
  const old = 'Doors open at 18:00.'
  await send(2, old, [schedule(old)])
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const extra = 'Doors open at 11:00 on weekends.'
  await send(3, 'Doors open at 18:00 on weekdays but ' + extra, [schedule(extra, extra, 'weekend')])
  assert.equal(memory.facts().length, 2)
  const card = memory.suggestions()[0]!
  assert.equal(card.action, 'add')
  memory.decide(card.id, 'accept')
  const page = readPage(home, card.about)!.text
  assert.ok(page.includes(old) && page.includes(extra))
  const both = 'Doors open at 18:00 on Fridays and at 14:00 on Sundays.'
  await send(4, both, [{ ...schedule('Doors open at 14:00 on Sundays.', both), action: 'change', oldLine: old }])
  assert.ok(memory.facts().some(f => f.text === old))
  assert.equal(memory.suggestions()[0]?.action, 'add')
})

test('a thank-you can contain a separate fact, even under a social reply marker', async t => {
  const { send, memory } = trial(t)
  for (const text of ['Thanks, I moved to Rotterdam', 'Thank you, I teach on Thursdays now', 'Thanks! I started a pottery class']) {
    await send(3, text, [fact(text, '', '', 'detail', '')], {}, text.includes('!') ? '[SOCIAL] Wonderful!' : 'You’re welcome!')
  }
  assert.equal(memory.facts().length, 3)
})

test('a stated move between two times updates just that rule on approval across clock formats', async t => {
  const { send, memory, home } = trial(t)
  const old = 'Classes start at 18h.'
  await send(1, old, [schedule(old)])
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const request = 'Move my classes from 6pm to 7pm'
  await send(4, request, [schedule('Classes start at 7pm.', request, 'class time')], { type: 'correction' })
  const card = memory.suggestions()[0]!
  assert.equal(card.beforeText, old)
  assert.equal(card.afterText, 'Classes start at 7pm.')
  assert.ok(memory.facts().some(f => f.text === old))
  memory.decide(card.id, 'accept')
  assert.equal(readPage(home, card.about)?.text.trim(), card.afterText)
  assert.deepEqual(memory.facts().map(f => f.text), [card.afterText])
  const later = 'Move my classes from 19:00 to 20:00'
  await send(5, later, [schedule('Classes start at 20:00.', later)], { type: 'correction' })
  const pending = memory.suggestions()[0]!
  assert.equal(pending.beforeText, card.afterText)
  memory.decide(pending.id, 'reject')
  assert.equal(readPage(home, card.about)?.text.trim(), card.afterText)
  assert.ok(memory.facts().some(f => f.text === card.afterText))
})

test('missing punctuation still blocks an invented price or payment sum', async t => {
  const { send, ask } = trial(t)
  const text = 'I refunded a buyer £17 for a print today'
  await send(2, text, [fact(text, '17', '', 'return')])
  const price = await ask('how much does my print cost', 'Your print costs £17.', { operation: 'recall' })
  assert.doesNotMatch(price.preview + price.answer, /17/)
  for (const amount of ['30', '20']) {
    const paid = 'Birch paid me £' + amount + ' today'
    await send(3, paid, [fact(paid, amount, 'Birch')])
  }
  const sum = await ask('Tell me how much Birch paid in March', 'Birch paid you £50.', { operation: 'recall' })
  assert.doesNotMatch(sum.preview + sum.answer, /50/)
})

test('seasonal item labels are not dates even after a correction removes the wording', async t => {
  const { send, ask } = trial(t)
  const first = 'Rowan paid me 820 USD for the winter lookbook today'
  await send(2, first, [fact(first, '820', 'Rowan')])
  const fix = 'Rowan was 280 USD, not 820'
  await send(4, fix, [{ ...fact(fix, '280', 'Rowan', 'income', ''), action: 'change', replaces: '1' }], { type: 'correction' })
  const marker = '[INCOME]{"scope":"party","subject":"Rowan"}'
  const result = await ask('What did Rowan pay for the winter lookbook?', marker)
  assert.match(result.answer, /280/)
  assert.doesNotMatch((await ask('What did Rowan pay for the autumn shoot?', marker)).answer, /Which dates|280/)
  assert.match((await ask('What did Rowan pay last winter?', marker)).answer, /Which dates/)
  const other = 'Hazel paid me 820 USD for the sign today'
  await send(6, other, [fact(other, '820', 'Hazel')])
  const stale = await ask('What has Rowan paid me?', 'Rowan paid you $820.', { operation: 'recall' })
  assert.match(stale.preview, /280/)
  assert.doesNotMatch(stale.answer, /820/)
})

test('markers in prose or after a plugin call never reach the preview or transcript', async t => {
  const { send, ask, memory } = trial(t)
  const text = 'Elm paid me £76 today'
  await send(2, text, [fact(text, '76', 'Elm')])
  const question = 'How much did Elm pay me?'
  const marker = '[INCOME]{"scope":"party","subject":"Elm"}'
  const first = await ask(question, 'Checking. ' + marker)
  assert.match(first.preview, /£76/)
  let calls = 0, preview = ''
  const result = await chat(memory, question, 'tools', {
    async complete(task) {
      if (task !== 'chat') return JSON.stringify({ type: 'question', operation: 'recall', facts: [] })
      return calls++ ? marker : '[PLUGIN]{"plugin":"deals","command":"list","args":{}}'
    }
  }, { onReply: x => { preview = x }, tools: {
    catalog: [{ plugin: 'deals', command: 'list', description: '', arguments: {}, required: [], requiresApproval: false }],
    async call() { return { result: [] } }
  } })
  for (const reply of [preview, result.answer, first.answer]) {
    assert.match(reply, /£76/)
    assert.doesNotMatch(reply, /\[INCOME\]/)
  }
})

test('a short currency clarification fills the single open receipt', async t => {
  for (const [i, reply] of ['euros', 'it was in euros', 'in EUR'].entries()) {
    const { send, memory } = trial(t)
    const text = 'Paid ' + (45 + i) + ' for shipping today'
    await send(2, text, [fact(text, String(45 + i), '', 'expense')])
    assert.equal(memory.facts()[0]!.currency, null)
    const result = await send(2, reply, [fact(reply, '', '', 'currency', '')])
    assert.doesNotMatch(result.answer, /repeat/)
    assert.equal(memory.facts()[0]!.currency, 'EUR')
    assert.equal(memory.facts().length, 1)
  }
})
