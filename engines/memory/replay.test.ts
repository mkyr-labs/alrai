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
  for (const db of [memory.db, memory.index.db]) db.exec('PRAGMA synchronous=OFF; PRAGMA journal_mode=MEMORY')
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

// The same questions and provider picks run against each comparison build.
test('a conflicting payment ID cannot move an explicitly named receipt to a new day', async t => {
  const { memory, send } = trial(t)
  for (const [day, client] of [[4, 'Aspen'], [5, 'Oak']] as const) {
    const text = client + ' paid me today for the logo project'
    await send(day, text, [fact(text, '', client)])
  }
  const detail = 'The Oak logo payment was 900 EUR'
  const wrong = memory.facts().find(f => f.person === 'Aspen')!
  await send(10, detail, [{ ...fact(detail, '900', 'Oak', 'income', ''), action: 'change', replaces: wrong.id }])
  assert.deepEqual(memory.facts().map(f => [f.person, f.amount, localDay(f.validFrom)]),
    [['Oak', '90000', '2027-03-05'], ['Aspen', null, '2027-03-04']])
})

test('changing a package keeps its new quantity and does not inherit the per-call price', async t => {
  const { memory, send, ask } = trial(t)
  const first = 'Alex Vidal pays 180 USD per call'
  await send(2, first, [fact(first, '180', 'Alex Vidal', 'rate', '')])
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const next = 'Alex is moving to the 4-call package at 600 from this week.'
  await send(4, next, [{ ...fact('Alex is moving to a 4-call package for 600 USD', '600', 'Alex', 'rate', ''),
    action: 'change', replaces: '1' }])
  const card = memory.suggestions()[0]!
  assert.equal(card.action, 'change')
  assert.match(card.afterText, /4-call package.*600/)
  const answer = await ask('What does Alex pay now?', '[PRICE]{"scope":"party","subject":"Alex","matches":[1]}')
  assert.match(answer.answer, /600/)
  assert.doesNotMatch(answer.answer, /per call|180/)
})

test('refund reasons, billing months and corrected payments use one current receipt', async t => {
  const { send, ask } = trial(t)
  const back = 'Refunded Ari 150 for a cancelled appointment today'
  await send(3, back, [fact(back, '150', '', 'return')])
  const refund = await ask('What was the refund to Ari for?', '[EXPENSE]{"scope":"topic","refund":true,"matches":[1]}')
  assert.match(refund.preview, /150.*cancelled/)
  assert.equal(refund.answer, refund.preview)
  const paid = 'Research bulletin payout for February came in today, 1,140 EUR'
  await send(5, paid, [fact(paid, '1140')])
  const lookup = await ask('What was the bulletin payout for February?', '[INCOME]{"scope":"topic","matches":[1]}')
  assert.match(lookup.answer, /03-05.*1,140/)
  const initial = 'Atlas paid me 2520 USD today'
  await send(7, initial, [fact(initial, '2520', 'Atlas')])
  const fix = 'Correction for Atlas, it was 2250, I typed 2520 earlier.'
  const changed = await send(8, fix, [{ ...fact(fix, '2250', 'Atlas', 'income', ''), action: 'change', replaces: '1',
    text: 'Atlas paid 2250 USD' }], { type: 'correction' }, '[INCOME]')
  const current = await ask('Which payments came from Atlas?', '[INCOME]{"scope":"party","subject":"Atlas"}')
  assert.match(current.answer, /2,250/)
  for (const r of [refund, lookup, changed, current]) {
    assert.doesNotMatch(r.preview + r.answer, /2,?520|Money plugin|don’t remember|Which dates/)
  }
})

test('generalization across wording, language and provider picks', async t => {
  const missed: string[] = []
  const counts = new Map<string, number[]>()
  function check(group: string, label: string, ok: boolean) {
    const score = counts.get(group) ?? [0, 0]
    score[0]! += Number(ok)
    score[1]!++
    counts.set(group, score)
    if (!ok) missed.push(group + ' ' + label)
  }

  for (const [old, message, text] of [
    ['No calls before 10:00.', 'calls are fine from 09:30 now', 'Calls are fine from 09:30.'],
    ['I post at 18:00 every day.', "I’ve switched my posting to 19:00", 'I post at 19:00 every day.'],
    ['Stream starts at 8pm on Twitch.', 'the stream now starts at 9pm', 'Stream starts at 9pm on Twitch.'],
    ['Gym is at 07:30.', 'gym moved to 08:15', 'Gym is at 08:15.'],
    ['My live show starts at 20:00.', 'live show is at 21:00 rather than 20:00', 'Live show is at 21:00.'],
    ['Newsletter goes out at 6pm.', 'newsletter goes out at 7pm now', 'Newsletter goes out at 7pm.'],
    ['I edit for 2h every morning.', 'I edit for 3h every morning now', 'I edit for 3h every morning.'],
    ['Office hours are 9:00 to 17:00.', 'office hours are now 10:00 to 18:00', 'Office hours are 10:00 to 18:00.'],
    ['Training um 11:00.', 'Training ist jetzt um 12:00', 'Training um 12:00.']
  ] as const) {
    const { memory, send, home } = trial(t)
    await send(2, old, [schedule(old)])
    memory.decide(memory.suggestions()[0]!.id, 'accept')
    await send(4, message, [{ ...schedule(text, message), action: 'change', replaces: '1' }], { type: 'correction' })
    const card = memory.suggestions()[0]
    if (card) memory.decide(card.id, 'accept')
    check('time', message, card?.action === 'change' && readPage(home, card.about)?.text.trim() === text && memory.facts().length === 1)
  }

  for (const message of [
    'Just checked my bank, the Müller Café menu photos invoice was 480 CHF',
    'I looked today: the Müller Café menu photos were 480 CHF',
    'Müller Café menu photos invoice: 480 CHF', 'the menu photos came to 480 CHF',
    'Müller Café paid 480 CHF for the menu photos', 'Für die Fotos vom Menü bei Müller Café waren es 480 CHF'
  ]) {
    const { memory, send } = trial(t)
    const open = message.startsWith('Für') ? 'Müller Café bezahlte die Fotos vom Menü heute' :
      'Müller Café paid the invoice for the menu photos today'
    await send(4, open, [fact(open, '', 'Müller Café', 'income', open.endsWith('heute') ? 'heute' : 'today')])
    await send(10, message, [{ ...fact(message, '480', 'Müller Café', 'income', ''), action: 'change', replaces: '1' }])
    const [row] = memory.facts()
    check('late', message, memory.facts().length === 1 && row?.amount === '48000' && localDay(row.validFrom) === '2027-03-04')
  }

  {
    const { send } = trial(t)
    for (const [day, amount] of [[5, '640'], [8, '210'], [10, '330']] as const) {
      const text = 'Müller Café paid me ' + amount + ' CHF today'
      await send(day, text, [fact(text, amount, 'Müller Café')])
    }
    for (const [q, period, expected] of [
      ['What did I make from Monday to Wednesday?', 'from Monday to Wednesday', '210,330'],
      ['What did I earn between Monday and Wednesday?', 'between Monday and Wednesday', '210,330'],
      ['What did Müller Café pay me Wednesday for the photos?', 'Wednesday', '330'],
      ['Was kam von Montag bis Mittwoch rein?', 'von Montag bis Mittwoch', '210,330'],
      ['What did I earn over winter?', 'over winter', 'dates'],
      ['How much did I make during winter?', 'during winter', 'dates'],
      ['How much came in since Monday?', 'since Monday', '210,330']
    ] as const) {
      const reply = await send(12, q, [], { type: 'question', operation: 'income', scope: 'all', period }, '[INCOME]')
      const values = reply.answer.match(/\b(?:210|330|640)\b/g)?.sort().join(',')
      check('dates', q, expected === 'dates' ? /Which dates/.test(reply.answer) && !values : values === expected)
    }
  }

  {
    const { send, ask } = trial(t)
    const refund = 'Refunded a client 35 EUR for the yoga ebook today'
    await send(3, refund, [fact(refund, '35', '', 'return')])
    for (const q of ['How much is my yoga ebook?', 'how much do people pay for my yoga ebook?',
      'Was kostet mein Yoga-Ebook?', 'what price is my yoga ebook', 'Combien coûte mon ebook de yoga ?',
      'How much did the customer get back?']) {
      const back = q.includes('back')
      const result = await ask(q, back ? 'The customer got €35 back.' : 'Your yoga ebook is €35.', { operation: 'recall' })
      check('refund', q, [result.preview, result.answer].every(text => text.includes('35') === back))
    }
  }

  {
    const { home, memory, send, ask } = trial(t)
    const about = 'map:business/products'
    writePage(home, about, 'Meal guide: £19\nReel rate: €500\nFokus: €49 per month')
    writePage(home, 'map:finance/budget', 'Rent: £900\nIncome goal: €5,000 per month')
    memory.refresh()
    for (const [q, subject, expected] of [
      ['How much is my yoga guide?', 'yoga guide', ''], ['Was kostet mein Yoga-Guide?', 'Yoga-Guide', ''],
      ['What are my prices?', '', '19,49,500'], ['What does a reel cost?', 'reel', '500'],
      ['What is the yearly price of Fokus?', 'Fokus', ''], ['Was kostet Fokus pro Jahr?', 'Fokus', ''],
      ['Do you know the reel rate now?', 'reel', '650']
    ] as const) {
      if (expected === '650') {
        const change = 'My reel rate is now 650 EUR'
        await send(4, change, [{ ...fact(change, '650', '', 'rate', ''), about, key: 'reel rate', action: 'change',
          oldLine: 'Reel rate: €500' }], { type: 'correction' })
      }
      const scope = subject ? 'topic' : 'all'
      const result = await ask(q, '[PRICE]' + JSON.stringify({ subject, scope }), { operation: 'rate', subject, scope })
      check('prices', q, [result.preview, result.answer].every(text => {
        const amounts = (text.match(/\d+/g) ?? []).map(Number).sort((a, b) => a - b).join(',')
        return expected ? amounts === expected : !amounts && /unknown|don’t|don't|not have|never told/i.test(text)
      }))
    }
  }

  {
    const { memory, send } = trial(t)
    for (const [msg, type, keep] of [
      ['thanks so much!', 'statement', false], ['thx!', 'statement', false], ['merci beaucoup!', 'social', false],
      ['good night!', 'social', false], ['Cheers mate', 'statement', false], ['Gute Nacht!', 'social', false],
      ['Thanks, I moved to Lisbon', 'statement', true], ['Danke, ich wohne jetzt in Graz', 'statement', true]
    ] as const) {
      const before = memory.facts().length
      await send(3, msg, [fact(msg, '', '', 'preference', '')], { type }, '[SOCIAL] :)')
      check('social', msg, memory.facts().length === before + Number(keep))
    }
  }
  t.diagnostic([...counts].map(([group, score]) => group + ' ' + score.join('/')).join(', '))
  assert.deepEqual(missed, [])
})

test('review replays: distinguish lookups, writing tasks, and changes with a selected record', async t => {
  const { memory, home, send, ask } = trial(t)
  writePage(home, 'map:business/offers', 'Video edit: €120\nBrand audit: €900')
  writePage(home, 'map:finance/fixed-costs', 'Rent: €980\nInsurance: €85 per month')
  writePage(home, 'map:life/car', 'Lease: €210')
  const rate = 'Podcast edit costs 140 EUR'
  await send(2, rate, [fact(rate, '140', '', 'rate', '')])
  for (const [question, subject, matches, expected] of [
    ['What are my prices this month?', '', [], ['120', '900', '140']],
    ['How much do I charge for an edit?', 'edit', [], ['120', '140']],
    ['Was kostet ein Podcast-Schnitt?', 'Podcast-Schnitt', [1], ['140']],
    ['How much is podcast editing?', 'podcast editing', [1], ['140']]
  ] as const) {
    const marker = '[PRICE]' + JSON.stringify({ scope: subject ? 'topic' : 'all', subject, matches, unit: '' })
    const r = await ask(question, marker, { operation: 'rate' })
    for (const amount of expected) assert.ok(r.answer.includes(amount), question)
    assert.doesNotMatch(r.answer, /Rent|Lease|Insurance/)
    assert.equal(r.preview, r.answer)
  }
  const returned = 'gave Ines back 48 USD for the recipe course today'
  await send(4, returned, [fact(returned, '48', 'Ines', 'return')])
  for (const [question, draft, type] of [
    ['Write a caption for the recipe course', 'Cook along! My recipe course is $48.', 'request'],
    ['How much did I send Ines?', 'You sent Ines $48 for the recipe course.', 'question'],
    ['What did I give back for the recipe course?', 'You refunded $48.', 'question']
  ] as const) {
    const r = await ask(question, draft, { type, operation: 'recall' })
    assert.deepEqual([r.preview, r.answer], [draft, draft])
  }
  const caption = 'Cook along! My recipe course is $48.'
  const written = await ask('Could you draft an ad for the recipe course?', '[DRAFT] ' + caption, { type: 'request' })
  assert.deepEqual([written.preview, written.answer], [caption, caption])
  for (const [name, q] of [['Studio 54', 'Zeig mir die Zahlungen von Studio 54'],
    ['Summer Okafor', 'What did Summer Okafor pay me?'], ['Winter & Co', 'any payments from Winter & Co?']] as const) {
    const m = name + ' paid me 610 EUR for photos today'
    await send(5, m, [fact(m, '610', name)])
    const r = await ask(q, '[INCOME]' + JSON.stringify({ scope: 'party', subject: name }), { operation: 'recall' })
    assert.ok(r.answer.includes(name))
    assert.equal(r.answer.match(/610/g)?.length, 1)
  }
  const receipt = 'Dimitri paid me 220 EUR for a logo today'
  const request = 'who else paid this month?'
  const mixed = await send(6, receipt + ', ' + request, [fact(receipt, '220', 'Dimitri')],
    { type: 'mixed', request, operation: 'income', scope: 'all', period: 'this month' }, '[INCOME]{"scope":"all"}')
  assert.doesNotMatch(mixed.preview, /don’t remember/)
  assert.match(mixed.answer, /Studio 54/)
})

test('review replays: open receipts and exceptions survive a related but different statement', async t => {
  for (const [before, after, person, when] of [
    ['Brooklyn paid me for the reel edit today', 'Brooklyn paid me 500 USD for the podcast edit', 'Brooklyn', 'today'],
    ['Çelik Kahve hat heute für die Fotos bezahlt', 'Çelik Kahve hat 500 EUR für neue Fotos überwiesen', 'Çelik Kahve', 'heute']
  ] as const) {
    const { memory, send } = trial(t)
    await send(4, before, [fact(before, '', person, 'income', when)])
    await send(12, after, [{ ...fact(after, '500', person, 'income', ''), replaces: '1' }])
    assert.deepEqual(memory.facts().map(f => [f.kind, localDay(f.validFrom)]),
      [['payment', '2027-03-12'], ['event', '2027-03-04']])
  }
  for (const [old, next, action] of [
    ['Bedtime is 23:00.', 'I go to bed at 22:15.', 'change'],
    ['Feierabend ist um 18:00.', 'Schluss um 17:00.', 'change'],
    ['I post at 18:00.', 'On weekends I post at 11:00.', 'add'],
    ['Ich trainiere um 07:00.', 'Samstags trainiere ich um 10:00.', 'add']
  ] as const) {
    const { memory, send } = trial(t)
    await send(3, old, [schedule(old)])
    memory.decide(memory.suggestions()[0]!.id, 'accept')
    await send(10, next, [{ ...schedule(next), action: 'change', replaces: '1' }], { type: 'correction' })
    const card = memory.suggestions()[0]!
    assert.equal(card.action, action)
    assert.ok(memory.facts().some(f => f.text === old))
    memory.decide(card.id, 'accept')
    assert.equal(memory.facts().some(f => f.text === old), action === 'add')
  }
  const { send, memory } = trial(t)
  for (const m of ["I'm vegan", 'no sugar please', 'ich bin Veganer']) {
    await send(4, m, [fact(m, '', '', 'preference', '')], { type: 'statement' }, '[SOCIAL] 🙂')
    assert.ok(memory.facts().some(f => f.text === m))
  }
  assert.equal(memory.suggestions().length, 0)
})
