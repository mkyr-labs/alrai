import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chat } from '@alrai/assistant'
import { localDay, readPage, setClock, writePage } from '@alrai/kit'
import { financeNotice, Memory } from './index.ts'

const pit = 'map:business/clients/pit'

function extraction(facts: object[], operation = 'remember', from = '', until = '') {
  return {
    async complete(task: string) {
      return task === 'memory' ? JSON.stringify({ operation, facts, from, until }) : 'I saved it. Total 999.'
    }
  }
}

test('topic swaps produce the same suggestions, replacement and approval state', async t => {
  for (const topic of ['Reels', 'Podcast episodes']) {
    const { memory, home } = fixture(t)
    const about = 'map:work'
    const sayDay = (day: string, action: string) => {
      const message = topic + ' — ' + day
      return chat(memory, message, 'test', extraction([{
        kind: 'detail', about, key: 'publication', quote: message, text: message, action,
        replaces: action === 'add' ? '' : '1'
      }]))
    }
    const first = await sayDay('Wednesday', 'add')
    assert.match(first.notice!, /Waiting for your OK/)
    assert.equal(readPage(home, about), undefined)
    memory.decide(memory.suggestions()[0]!.id, 'accept')
    const second = await sayDay('Saturday', 'change')
    assert.doesNotMatch(second.answer, /saved/i)
    assert.equal(memory.suggestions()[0]?.beforeText, topic + ' — Wednesday')
    memory.decide(memory.suggestions()[0]!.id, 'accept')
    assert.equal((await sayDay('Saturday', 'repeat')).notice, undefined)
    assert.deepEqual(memory.facts().map(f => f.text), [topic + ' — Saturday'])
    assert.equal(memory.suggestions().length, 0)
  }
})

test('a future rate preserves January when February starts', async t => {
  const { memory, home } = fixture(t)
  for (const [amount, start] of [['1,200', ''], ['1,500', '2026-02-01']] as const) {
    const text = 'Pit £' + amount
    const quote = text + (start ? ' from February' : '')
    await chat(memory, quote, 'rates', extraction([{
      about: pit, key: 'price', kind: 'rate', text, quote, amount, currency: 'GBP', valid_from: start,
      action: start ? 'change' : 'add', replaces: start ? '1' : ''
    }]))
    const change = memory.suggestions()[0]!
    if (start) assert.match(change.afterText, /1,200.*January.*1,500.*February/i)
    memory.decide(change.id, 'accept')
  }
  assert.match(memory.facts()[0]!.text, /1,200/)
  setClock(home, '2026-02-01')
  assert.match(memory.facts()[0]!.text, /1,500/)
  const january = memory.recall('Pit', 2000, undefined, [], '2026-01-15')
  assert.match(january.facts[0]!.text, /1,200/)
})

test('chat lists dated payments without displaying or logging a draft total', async t => {
  const { memory } = fixture(t)
  for (const [text, amount, kind] of [
    ['Invoice 88 £34.99', '34.99', 'expense'], ['Invoice 29 £0.01', '0.01', 'expense'],
    ['Ticket 99 $20', '20', 'expense'], ['Fee £50', '50', 'rate'], ['Payment £300', '300', 'income'],
    ['Old £63 on 2025-12-10', '63', 'expense'], ['Typo £7', '700', 'expense']
  ] as const) {
    await chat(memory, text, 'test', extraction([{
      about: 'map:work', key: text, kind, text, quote: text, amount, action: 'add',
      when: text.includes('2025') ? '2025-12-10' : '', valid_from: text.includes('2025') ? '2025-12-10' : ''
    }]))
  }
  memory.db.prepare("UPDATE facts SET text='Receipt 100' WHERE amount='3499'").run()
  const previews: string[] = []
  const result = await chat(memory, 'How much did I spend in January 2026?', 'test', {
    async complete(task) {
      return task === 'chat' ? 'You spent £35 and $20.' : JSON.stringify({
        type: 'question', operation: 'expense', scope: 'all', facts: []
      })
    }
  }, { onReply: text => previews.push(text) })
  assert.deepEqual(previews, [financeNotice])
  assert.equal(memory.recent('test').at(-1)?.answer, result.answer)
  assert.match(result.answer, /2026-01-01 .*£34\.99/)
  assert.match(result.answer, /2026-01-01 .*£0\.01/)
  assert.match(result.answer, /2026-01-01 .*\$20\b/)
  assert.match(result.answer, /totals.*Money plugin/)
  assert.doesNotMatch(result.answer, /£35|700|£63|£50|£300/)
})

// Mirror the two provider replies without opening a network connection.
function moneyChat(memory: Memory, message: string, facts: object[], query = {}, reply = 'OK') {
  return chat(memory, message, 'money', {
    async complete(task) {
      return task === 'chat' ? reply : JSON.stringify({
        type: facts.length ? 'statement' : 'question', operation: facts.length ? 'remember' : 'income',
        facts, ...query
      })
    }
  })
}

function payment(text: string, amount: string, when = '', kind = 'income') {
  return { text, amount, when, quote: text, kind, about: 'map:money', action: 'add', key: 'transfer' }
}

test('payment lists respect inclusive ranges, rolling windows and quarters and ask about unknown periods', async t => {
  const { memory, home } = fixture(t)
  for (const [day, amount] of [['2026-11-10', '100'], ['2027-03-10', '10'], ['2027-04-10', '20'], ['2027-05-10', '5']] as const) {
    setClock(home, day)
    const text = 'Received £' + amount + ' today.'
    await moneyChat(memory, text, [payment(text, amount, 'today')])
  }
  setClock(home, '2027-05-19')
  for (const [period, amounts] of [
    ['since March', ['£5', '£20', '£10']], ['from March to May', ['£5', '£20', '£10']],
    ['in March and April', ['£20', '£10']], ['between 10 April and 10 May', ['£5', '£20']],
    ['in the last 30 days', ['£5']], ['this quarter', ['£5', '£20']],
    ['in Q1 2027', ['£10']], ['im 1. Quartal 2027', ['£10']]
  ] as const) {
    const result = await moneyChat(memory, 'How much did I earn ' + period + '?', [])
    assert.deepEqual(result.answer.match(/£\d+/g), amounts, period)
  }
  const fifth = 'Received £9 on 5 May.'
  await moneyChat(memory, fifth, [payment(fifth, '9', '5 May')])
  const result = await moneyChat(memory, 'How much did I earn on the 5th of May?', [], { period: '5th of May' })
  assert.deepEqual(result.answer.match(/£\d+/g), ['£9'])
  for (const period of ['during the trip', 'up to March 2027', 'in spring 2027', 'im Winter 2026']) {
    const unknown = await moneyChat(memory, 'How much did I earn ' + period + '?', [], { period })
    assert.match(unknown.answer, /\?$/, period)
    assert.doesNotMatch(unknown.answer, /£/)
  }
})

test('payment lists use the party in the approved line and only matching IDs for a topic', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-02-15')
  for (const [amount, when] of [['1200', 'Feb 2'], ['1500', 'Feb 10']] as const) {
    const text = 'northwind paid ' + amount + ' usd on ' + when
    await moneyChat(memory, text, [payment(text, amount, when)])
    memory.decide(memory.suggestions()[0]!.id, 'accept', 'Northwind paid $' + amount + ' on ' + when)
  }
  const sponsor = await moneyChat(memory, 'how much has northwind paid me in february in total', [],
    { scope: 'party', subject: 'Northwind Markets', period: 'February 2027' })
  assert.match(sponsor.answer, /2027-02-02 .*\$1,200/)
  assert.match(sponsor.answer, /2027-02-10 .*\$1,500/)
  assert.doesNotMatch(sponsor.answer, /2,700/)
  for (const [amount, when] of [['1800', 'Jan 28'], ['2400', 'Feb 8']] as const) {
    const text = 'Harbor Prop paid ' + amount + ' usd on ' + when
    await moneyChat(memory, text, [payment(text, amount, when)])
  }
  const matches = memory.facts().filter(f => f.text.includes('Harbor')).map(f => f.id)
  const payouts = await moneyChat(memory, 'what have my prop firm payouts added up to in q1 so far', [],
    { scope: 'topic', subject: 'prop firm', period: 'Q1 2027', matches }, '[INCOME]')
  assert.deepEqual(payouts.answer.match(/\$[\d,]+/g), ['$2,400', '$1,800'])
  const firstRate = 'tradingview 60 usd a month'
  await moneyChat(memory, firstRate, [{ ...payment(firstRate, '60', '', 'rate'), key: 'subscription' }])
  const increase = 'tradingview is going up to 65 usd a month from march 1'
  await moneyChat(memory, increase, [{ ...payment(increase, '65', '', 'rate'), key: 'subscription',
    replaces: memory.facts()[0]!.id, action: 'change', valid_from: '2027-02-15' }])
  assert.equal(memory.facts().find(f => f.key === 'subscription')?.amount, '6000')
  const charges = 'tradingview 60 and the data feed 35 were both PAID today. thats 95 usd'
  await moneyChat(memory, charges, [
    { ...payment('tradingview 60', '60', 'today', 'expense'), action: 'change' },
    { ...payment('the data feed 35', '35', 'today', 'expense'), action: 'change' }
  ], { type: 'correction' })
  const started = 'started descript today, video editing tool, 24 eur a month'
  await moneyChat(memory, started, [payment(started, '24', '', 'rate')])
  const software = memory.facts().filter(f => f.flow === 'expense' || f.kind === 'rate').map(f => f.id)
  const book = 'bought a book, 35 usd, not software'
  await moneyChat(memory, book, [{ ...payment(book, '35', '', 'expense'), key: 'book' }])
  assert.equal(memory.facts().filter(f => f.flow === 'expense').length, 3)
  const spend = await moneyChat(memory, 'what did i spend on software in february so far', [],
    { operation: 'expense', scope: 'topic', subject: 'software', matches: software }, '[EXPENSE]')
  assert.deepEqual(spend.answer.match(/\$\d+/g)?.sort(), ['$35', '$60'])
  assert.doesNotMatch(spend.answer, /book|€24/)
})

test('unit sales stay as events and only actual transfers appear in the payment list', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-02-01')
  const price = 'i sell a course called gold rules, its 149 usd'
  const sold = 'january i sold 6 of them'
  await moneyChat(memory, price + '. ' + sold, [payment(price, '149', '', 'rate'),
    { ...payment(sold, '149', 'january'), quantity: '6' }])
  const rate = memory.facts().find(f => f.kind === 'rate')!
  const next = 'sold 3 courses today at 149 each'
  await moneyChat(memory, next, [{ ...payment(next, '149', 'today'), quantity: '3', price: rate.id }])
  setClock(home, '2027-02-06')
  const refund = 'processed the refund today, 149 usd back to the buyer'
  await moneyChat(memory, refund, [payment(refund, '149', 'today', 'return')])
  const query = { scope: 'topic', subject: 'course', matches: memory.facts().map(f => f.id) }
  const result = await moneyChat(memory, 'whats my course net for q1 so far, january plus february', [], query)
  assert.match(result.answer, /2027-02-06 .*\$149 .*Refund issued/)
  assert.doesNotMatch(result.answer, /894|447|1,192|1,341/)
  assert.equal(memory.facts().filter(f => f.kind === 'payment').length, 1)
  assert.deepEqual(memory.facts().filter(f => f.kind === 'event').map(f => f.text), [next, sold])
})

test('two receipts retain their own dates, names and quotes through a date clarification', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-02-02')
  const first = 'northwind paid me 1200 usd today for the jan 30 video.'
  const second = 'harbor prop paid my january payout, 1800 usd'
  const message = first + ' also ' + second
  await moneyChat(memory, message, [
    { ...payment(first, '1200'), text: message }, { ...payment(second, '1800', 'january'), person: 'Harbor Prop' }
  ])
  assert.equal(memory.suggestions()[0]?.afterText, '2027-02-02: ' + first.replace(' today', ''))
  const [harbor, sponsor] = memory.facts()
  const when = 'harbor was late january, around jan 28.'
  const other = 'northwind was today (feb 2)'
  const result = await moneyChat(memory, when + ' ' + other, [
    { ...payment(other, '', 'today'), action: 'change', replaces: sponsor!.id },
    { ...payment(when, '', 'late january, around jan 28'), action: 'change', replaces: harbor!.id }
  ], { type: 'correction' })
  assert.doesNotMatch(result.notice ?? '', /\?/)
  const receipts = memory.facts().map(f => [f.person, f.amount, localDay(f.validFrom)])
  assert.deepEqual(receipts, [['Harbor Prop', '180000', '2027-01-28'], [null, '120000', '2027-02-02']])
  setClock(home, '2027-02-05')
  const paid = 'paid ines 450 eur today for january'
  const turn = await moneyChat(memory, paid, [payment(paid, '450', '', 'expense')])
  assert.doesNotMatch(turn.notice ?? '', /\?/)
  assert.equal(localDay(memory.facts()[0]!.validFrom), '2027-02-05')
})

test('category lists use matching receipts and mixed messages include the payment just reported', async t => {
  const { memory } = fixture(t)
  for (const [quote, amount] of [['£45 on train tickets', '45'], ['£300 on a camera', '300']] as const) {
    await moneyChat(memory, quote, [payment(quote, amount, '', 'expense')])
  }
  const matches = memory.facts().filter(f => f.text.includes('train')).map(f => f.id)
  const tickets = await moneyChat(memory, 'How much did I spend on train tickets?', [],
    { operation: 'expense', subject: 'train tickets', scope: 'topic', matches })
  assert.deepEqual(tickets.answer.match(/£\d+/g), ['£45'])
  const quote = 'Paid £20 for tape today.'
  const request = 'What have I spent this month?'
  const result = await moneyChat(memory, quote + ' ' + request, [payment(quote, '20', 'today', 'expense')],
    { type: 'mixed', request, operation: 'expense', scope: 'all' })
  assert.deepEqual(result.answer.match(/£\d+/g)?.sort(), ['£20', '£300', '£45'])
  assert.equal(memory.recent('money').at(-1)?.answer, result.answer.replace('\n' + result.notice, ''))
})

test('payment IDs alone correct or retract transfers, including a date and amount together', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-05-19')
  const correct = (text: string, amount: string, when = '', action = 'change') =>
    moneyChat(memory, text, [{ ...payment(text, amount, when), action, replaces: '1' }], { type: 'correction' })
  const quote = 'Nova paid me £500 today.'
  await moneyChat(memory, quote, [{ ...payment(quote, '500', 'today'), person: 'Nova' }])
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  await correct('It was £450, not £500.', '450')
  assert.match((await moneyChat(memory, 'How much did Nova pay?', [], { subject: 'Nova' })).answer, /£450 .*Nova/)
  assert.equal(memory.suggestions()[0]?.beforeText, '2027-05-19: Nova paid me £500.')
  await correct('Nova did not pay me.', '', '', 'remove')
  assert.doesNotMatch((await moneyChat(memory, 'How much have I earned?', [])).answer, /£/)
  assert.equal(memory.suggestions()[0]?.action, 'remove')
  const undated = 'I got £420 from Fenn last week.'
  await moneyChat(memory, undated, [{ ...payment(undated, '420', 'last week'), person: 'Fenn' }])
  const change = 'It was Friday, and it was £450.'
  await moneyChat(memory, change, [{ ...payment(change, '450', 'Friday'), action: 'change',
    replaces: memory.facts().find(f => f.kind === 'undated')!.id }], { type: 'correction' })
  const result = await moneyChat(memory, 'How much did I earn in May?', [])
  assert.match(result.answer, /2027-05-14 .*£450 .*Fenn/)
  assert.doesNotMatch(result.answer, /420/)
})

test('only the quoted transfer date applies, and a conflicting date needs clarification', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-05-19')
  for (const [message, amount, when, date] of [
    ['Paid £500 for the 3rd video.', '500', '', '2027-05-19'],
    ['Bought a lens for £340. Dani films on Thursday.', '340', '', '2027-05-19'],
    ['Ich habe hier 30 € bezahlt.', '30', '', '2027-05-19'],
    ['Paid £90 on Friday 23 April.', '90', 'on Friday 23 April', '2027-04-23']
  ] as const) {
    await moneyChat(memory, message, [{ ...payment(message, amount, when, 'expense'), valid_from: date }])
    const fact = memory.facts().find(f => f.amount === amount + '00')!
    assert.equal(fact.kind, 'payment')
    assert.equal(localDay(fact.validFrom), date)
  }
  const text = 'Paid £100 on Friday 22 April.'
  const result = await moneyChat(memory, text, [{ ...payment(text, '100', 'Friday 22 April', 'expense'), valid_from: '2027-04-22' }])
  assert.match(result.notice!, /day/)
  assert.equal(memory.facts()[0]?.kind, 'undated')
})

// Captured extraction fields, including inferred dates, bad IDs and conflicting action labels.
test('a member’s quoted payment day beats provider annotations and defaults', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-05-17')
  const nova = 'Nova paid me £500 on Friday.'
  for (const [when, valid_from] of [['Friday (2027-05-15)', ''], ['Friday', '2027-05-17']] as const) {
    await moneyChat(memory, nova, [{ quote: nova, text: nova, kind: 'income', amount: '500', currency: 'GBP',
      when, valid_from, person: 'Nova', about: 'map:people/nova', key: 'payment_received', action: 'add' }],
    { operation: 'income', subject: 'Nova' })
  }
  await moneyChat(memory, 'Ich habe am Freitag ein Mikrofon für 30 € gekauft.', [{
    kind: 'expense', key: 'expense', amount: '30', about: 'map:work', quote: '30 €', text: '30 €',
    action: 'add', valid_from: '2027-05-17', when: 'am Freitag', currency: ''
  }])
  assert.deepEqual(memory.facts().map(f => [f.kind, localDay(f.validFrom)]),
    [['payment', '2027-05-14'], ['payment', '2027-05-14']])
})

test('change labels on refunds and settled rates do not erase or discard transfers', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-04-02')
  const rate = 'Starting 1 April 2027, Atlas School will pay €420 per workshop. March stays €350.'
  await moneyChat(memory, rate, [{ ...payment(rate, '420', '', 'rate'), person: 'Atlas School' }])
  const atlas = 'Atlas School just paid me €420 for an April workshop.'
  await moneyChat(memory, atlas, [{ quote: atlas, kind: 'income', text: 'Received €420 from Atlas School for an April workshop.',
    amount: '420', currency: 'EUR', valid_from: '2027-04-01', valid_until: '2027-04-30', person: 'Atlas School',
    role: 'workshop payment', about: 'map:jules', key: 'refund 2027-03-23 EUR 42000 atlas school',
    action: 'change', replaces: '1', oldLine: rate }])
  assert.deepEqual(memory.facts().map(f => f.kind), ['payment', 'rate'])
  assert.equal(localDay(memory.facts()[0]!.validFrom), '2027-04-02')
  setClock(home, '2027-05-17')
  const amazon = 'Amazon refunded £10 for a broken cable today.'
  await moneyChat(memory, amazon, [{ quote: amazon, text: amazon, kind: 'refund', amount: '10', currency: 'GBP',
    valid_from: '2027-05-17', person: 'Amazon', role: 'seller', about: 'preference', key: 'broken cable',
    action: 'change', replaces: '', oldLine: '' }])
  assert.equal(memory.facts()[0]?.flow, 'refund')
  const spent = 'I paid Nova £80 today.'
  await moneyChat(memory, spent, [{ ...payment(spent, '80', 'today', 'expense'), person: 'Nova' }])
  const refund = 'Nova refunded me £50 today.'
  await moneyChat(memory, refund, [{ ...payment(refund, '50', 'today', 'refund'), person: 'Nova', action: 'change',
    replaces: memory.facts().find(f => f.flow === 'expense')!.id }])
  const list = await moneyChat(memory, 'How much have I spent?', [], { operation: 'expense', scope: 'all' })
  assert.match(list.answer, /£10 .*Refund from Amazon/)
  assert.match(list.answer, /£50 .*Refund from Nova/)
  assert.match(list.answer, /£80 .*To Nova/)
  assert.doesNotMatch(list.answer, /£20/)
})

test('a different currency keeps both purchases even with a correction label and copied old line', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-03-21')
  const original = 'Paid €23.40 for market data today.'
  await moneyChat(memory, original, [{ quote: original, kind: 'expense', text: '€23.40', amount: '23.40',
    currency: 'EUR', valid_from: '2027-03-21', person: 'jules', role: 'market data', about: 'map:jules',
    key: 'expense', action: 'add' }])
  setClock(home, '2027-03-26')
  const later = 'I spent $12 on a data export today.'
  await moneyChat(memory, later, [{ quote: later, kind: 'expense', text: 'Paid $12 for data export today.',
    amount: '12', currency: 'USD', valid_from: '2027-03-26', valid_until: '2027-03-26', person: 'jules',
    role: 'member', about: 'map:jules', key: 'payment', action: 'change', replaces: '1', oldLine: original }],
  { type: 'correction' })
  assert.deepEqual(memory.facts().map(f => [f.amount, f.currency]), [['1200', 'USD'], ['2340', 'EUR']])
  const unmatched = 'Actually, it was $15.'
  const result = await moneyChat(memory, unmatched, [{ ...payment(unmatched, '15', '', 'expense'),
    action: 'change', replaces: '99' }], { type: 'correction' })
  assert.match(result.notice!, /which payment/i)
  assert.equal(memory.facts().length, 2)
})

test('ordinary words and prior payments cannot supply a missing currency while a familiar lowercase code works', async t => {
  const { memory } = fixture(t)
  const seed = 'Nova paid me £100 today.'
  await moneyChat(memory, seed, [payment(seed, '100')])
  for (const [q, amount] of [['paid 45 for all 3 lights', '45'], ['bought the top 5 presets for 20', '20'],
    ['try 2 of the lens cost me 60', '60']] as const) {
    await moneyChat(memory, q, [payment(q, amount, '', 'expense')])
  }
  assert.deepEqual(memory.facts().map(f => f.currency), [null, null, null, 'GBP'])
  for (const text of ['Paid 12 CAD', 'Paid 18 cad']) {
    await moneyChat(memory, text, [payment(text, text.slice(5, 7), '', 'expense')])
    assert.equal(memory.facts()[0]!.currency, 'CAD')
  }
})

test('an unambiguous later word of a company name resolves to the same contact', async t => {
  const { memory } = fixture(t)
  const text = 'Atlas School paid me £500 today.'
  await moneyChat(memory, text, [{ ...payment(text, '500'), person: 'Atlas School' }])
  for (const name of ['the school', 'Atlas', 'Atlas School']) {
    const r = await moneyChat(memory, 'How much did ' + name + ' pay me?', [], { scope: 'party', subject: 'Atlas School' })
    assert.match(r.answer, /£500/)
  }
})

test('a repeat on another day needs confirmation before counting as a second transfer', async t => {
  const { memory, home } = fixture(t)
  const quote = 'Nova paid me £500 today.'
  await moneyChat(memory, quote, [{ ...payment(quote, '500', 'today'), person: 'Nova' }])
  setClock(home, '2026-01-08')
  const again = 'Nova paid me £500 again today.'
  const repeat = { ...payment(again, '500', 'today'), person: 'Nova', action: 'repeat', replaces: '1' }
  const question = await moneyChat(memory, again, [repeat])
  assert.match(question.notice!, /same .*new payment/)
  assert.equal(memory.facts().length, 1)
  await moneyChat(memory, 'New one', [], { type: 'statement', confirmation: 'new' })
  const result = await moneyChat(memory, 'How much did I earn this month?', [])
  assert.match(result.answer, /2026-01-01 .*£500/)
  assert.match(result.answer, /2026-01-08 .*£500/)
  assert.doesNotMatch(result.answer, /1,000/)
  assert.equal(memory.facts().length, 2)
  setClock(home, '2026-01-15')
  const next = 'Nova paid me another £200.'
  await moneyChat(memory, next, [{ ...payment(next, '200'), person: 'Nova', action: 'change', replaces: '1' }])
  assert.deepEqual(memory.facts().map(f => f.amount), ['20000', '50000', '50000'])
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

test('rejecting a transfer keeps other facts, the original transcript and the last accepted version', async t => {
  const { memory } = fixture(t)
  const paid = 'Nova paid me £500 today.'
  const detail = 'My editor is Ines.'
  await moneyChat(memory, paid + ' ' + detail, [payment(paid, '500', 'today'), payment(detail, '', '', 'detail')])
  const dismiss = () => memory.decide(memory.suggestions()[0]!.id, 'reject')
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const extra = 'Pit paid me £125 today.'
  const other = 'My designer is Sam.'
  await moneyChat(memory, extra + ' ' + other, [payment(extra, '125', 'today'), payment(other, '', '', 'detail')])
  dismiss()
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  assert.match(JSON.stringify(memory.recent('money')), /Pit/)
  for (const context of [memory.recent('money', true), memory.episodes(true), memory.episodes()]) {
    assert.doesNotMatch(JSON.stringify(context), /Pit/)
    assert.match(JSON.stringify(context), /Sam/)
  }
  const corrected = 'Actually Nova paid £450.'
  await moneyChat(memory, corrected, [{ ...payment(corrected, '450'), action: 'change',
    replaces: memory.facts().find(f => f.kind === 'payment')!.id }], { type: 'correction' })
  dismiss()
  const refund = 'Refunded one buyer £149 today.'
  await moneyChat(memory, refund, [payment(refund, '149', 'today', 'return')])
  dismiss()
  assert.deepEqual(memory.facts().filter(f => f.kind === 'payment').map(f => f.amount), ['50000'])
  const list = await moneyChat(memory, 'How much did I earn?', [])
  assert.deepEqual(list.answer.match(/£\d+/g), ['£500'])
  assert.equal(memory.db.prepare("SELECT count(*) n FROM suggestions WHERE status='rejected'").get()?.n, 3)
})

test('a payment status question stays read-only and a dismissed rate is excluded from evidence', async t => {
  const { memory } = fixture(t)
  const text = 'second invoice sent to Northwind'
  await moneyChat(memory, text, [payment(text, '', '', 'unpaid')])
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const question = 'whats the status of the second northwind payment'
  const answer = 'Invoice sent, awaiting payment.'
  const reply = await moneyChat(memory, question, [payment(question, '', '', 'detail')],
    { type: 'question', operation: 'status', subject: '1' }, answer)
  assert.equal(reply.answer, answer)
  assert.equal(memory.suggestions().length, 0)
  const charge = 'he gets 300 eur a month'
  await moneyChat(memory, charge, [payment(charge, '300', '', 'rate')])
  memory.decide(memory.suggestions()[0]!.id, 'reject')
  assert.deepEqual(memory.visibleFacts().map(f => f.text), [text])
  assert.doesNotMatch(JSON.stringify(memory.recall(charge)), /300 eur/)
  await moneyChat(memory, charge, [payment(charge, '300', '', 'rate')])
  assert.equal(memory.suggestions().length, 1)
})

test('a payment clause survives a task, a question mark or a status marker, or asks for missing evidence', async t => {
  const { memory } = fixture(t)
  const pit = 'Pit paid me £200 today'
  const ada = 'Ada paid me £70 today'
  const request = 'Can you note that ' + ada + '?'
  await moneyChat(memory, pit + ', can you log it?', [payment(pit, '200')], { type: 'mixed', request: 'Log it' })
  await moneyChat(memory, request, [payment(ada, '70')], { type: 'mixed', request })
  const invoice = 'The second Nova invoice is paid now, £1,500 today.'
  await moneyChat(memory, invoice, [payment(invoice, '1500')], { operation: 'status' })
  const paid = 'Nova paid me £80 today.'
  await moneyChat(memory, 'Save this: ' + paid, [payment(paid, '80')], {}, '[STATUS]')
  const unknown = 'Sold two courses today.'
  const result = await moneyChat(memory, unknown, [{ ...payment(unknown, ''), quantity: '2' }])
  assert.doesNotMatch(result.notice ?? '', /\?/)
  assert.equal(memory.facts().find(f => f.kind === 'event')?.text, unknown)
  const incomplete = 'Nova finally paid me yesterday.'
  const followUp = await moneyChat(memory, incomplete, [payment(incomplete, '', 'yesterday')])
  assert.equal(followUp.notice, 'How much was it?')
  const event = memory.facts().find(f => f.text === incomplete)!
  assert.equal(event.kind, 'event')
  assert.equal(localDay(event.validFrom), '2025-12-31')
  assert.deepEqual(memory.facts().filter(f => f.kind === 'payment').map(f => f.amount), ['8000', '150000', '7000', '20000'])
})

test('a day reply resolves the previous turn even when a name was added or the receipt reworded', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-05-19')
  const original = 'Nova Media paid me £10 today.'
  await moneyChat(memory, original, [{ ...payment(original, '10'), person: 'Nova Media' }])
  const message = 'nova sent over the £420 last week'
  await moneyChat(memory, message, [{ ...payment(message, '420', 'last week'), text: 'Nova sent the £420 fee last week', person: 'nova' }])
  assert.equal(memory.facts()[0]!.kind, 'undated')
  await moneyChat(memory, 'Friday', [], { type: 'correction' })
  assert.equal(memory.facts()[0]!.kind, 'payment')
  assert.equal(localDay(memory.facts()[0]!.validFrom), '2027-05-14')
})

test('a status label or an embedded question cannot silently discard a personal detail', async t => {
  const { memory } = fixture(t)
  const editor = 'My editor is Ines'
  const accountant = 'Tomas is my accountant'
  const fact = (text: string) => ({ kind: 'detail', key: text, text, quote: text, about: 'map:team', action: 'add' })
  await moneyChat(memory, editor + ', can you note it?', [fact(editor)],
    { type: 'statement', operation: 'status' }, '[STATUS]')
  const message = 'Can you note that ' + accountant + '?'
  await moneyChat(memory, message, [fact(accountant)], { type: 'mixed', request: message, operation: 'status' })
  assert.deepEqual(memory.facts().map(f => f.text), [accountant, editor])
  const missed = await moneyChat(memory, 'Our deadline is Friday.', [{ ...fact('Our deadline is Friday.'), text: '' }])
  assert.match(missed.notice!, /repeat/)
  assert.equal(memory.facts().length, 2)
})

test('a writing request is answered before extraction and never becomes a fact', async t => {
  const { memory } = fixture(t)
  const request = 'Write me a short plan for my podcast.'
  const reply = '1. My episodes are recorded on Thursdays.\n2. Save 10% of the £40 budget.'
  const order: string[] = []
  const result = await chat(memory, request, 'plan', {
    async complete(task) {
      order.push(task)
      return task === 'chat' ? reply : JSON.stringify({ type: 'request', summary: request, facts: [{
        kind: 'detail', about: pit, key: 'plan', text: request, quote: request, action: 'add'
      }] })
    }
  }, { onReply: text => order.push(text) })
  assert.deepEqual(order, ['chat', reply, 'memory'])
  assert.equal(result.answer, reply)
  assert.deepEqual(memory.facts(), [])
  assert.deepEqual(memory.episodes(), [])
  assert.deepEqual(memory.suggestions(), [])
})

test('payment dates follow the quoted weekday or relative day without an inferred ISO date', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2026-03-31T12:00:00Z')
  for (const [message, amount, when, date] of [
    ['Paid £8 on Friday', '8', 'on Friday', '2026-03-27'],
    ['Paid £9 3 days ago', '9', '3 days ago', '2026-03-28'],
    ['Am Freitag habe ich 10 € bezahlt', '10', 'Am Freitag', '2026-03-27']
  ] as const) {
    await chat(memory, message, 'dates', extraction([{
      kind: 'expense', key: message, action: 'add', about: pit, quote: message, text: message,
      amount, when
    }]))
    assert.equal(localDay(memory.facts()[0]!.validFrom), date)
  }
  assert.equal(memory.facts().length, 3)
})

test('a follow-up changing the 12th to the 15th replaces the original invoice date', async t => {
  const { memory } = fixture(t)
  await say(memory, 'Pit wants invoices on the 12th', 'invoice')
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  await chat(memory, 'Actually, the 15th.', 'invoice', {
    async complete(task, prompt) {
      if (task === 'chat') return 'Invoices on the 15th.'
      const input = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
      assert.match(input.recent.at(-1).user, /12th/)
      return JSON.stringify({ type: 'correction', facts: [{
        about: pit, key: 'date', action: 'change', replaces: input.known[0].id,
        kind: 'detail', quote: 'Invoices on the 15th.', text: 'Invoices on the 15th.'
      }] })
    }
  })
  assert.deepEqual(memory.facts().map(f => f.text), ['Invoices on the 15th'])
  assert.equal(memory.suggestions()[0]!.beforeText, 'Invoices on the 12th')
})

// Supply only the model's extraction. Questions are answered from retrieved context.
async function say(memory: Memory, message: string, session: string) {
  return chat(memory, message, session, {
    async complete(task, prompt) {
      if (task === 'chat') {
        const { context } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
        return context.facts[0]?.text ?? 'OK'
      }
      const previous = memory.facts()[0]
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
  assert.equal(readPage(home, pit)!.text, '')
  writePage(home, pit, 'Invoices on the 1st\n')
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
  for (const prompt of requests) assert.doesNotMatch(prompt, /violet sample/)
  // The extraction still gets the surviving fact.
  assert.match(requests.at(-1)!, /logo/)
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
  const pages = [pit, 'map:business']
  assert.deepEqual(f.memory.index.linkedAddresses(pages),
    new Set(pages.flatMap(p => f.memory.index.links(p).map(l => l.address))))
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
  const corrected = await say(memory, 'Pit now wants them on the 15th', 'second')
  assert.match(corrected.notice!, /Waiting for your OK/)
  assert.match(readPage(home, pit)!.text, /1st/)
  const [current, old] = memory.facts(true)
  assert.equal(old!.replacedBy, current!.id)
  assert.equal(old!.validUntil, current!.validFrom)
  assert.match(old!.text, /1st/)
  assert.doesNotMatch(JSON.stringify(memory.recall('Pit invoices')), /1st/)
  const first = await say(memory, 'When does Pit want invoices?', 'third')
  assert.equal(first.answer, 'Invoices on the 15th')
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

test('test trace is opt-in, records only structured decisions and clears on Forget', async t => {
  const { home, memory } = fixture(t)
  const trace = join(home, 'memory', 'trace.jsonl')
  const previous = process.env.ALRAI_TRACE
  t.after(() => {
    if (previous === undefined) delete process.env.ALRAI_TRACE
    else process.env.ALRAI_TRACE = previous
  })
  delete process.env.ALRAI_TRACE
  const original = 'Larch paid me €120 today'
  await moneyChat(memory, original, [payment(original, '120', 'today')])
  assert.equal(existsSync(trace), false)
  process.env.ALRAI_TRACE = '1'
  const text = 'Larch paid €110, not €120'
  const result = await moneyChat(memory, text, [{ ...payment(text, '110'), person: 'Larch', action: 'change',
    replaces: '1', arbitrary: 'never-record-this' }], { type: 'correction', headers: 'never-record-this' })
  memory.decide(memory.suggestions()[0]!.id, 'accept')
  const logged = readFileSync(trace, 'utf8')
  assert.doesNotMatch(logged, /Larch|never-record-this|headers|paid|prompt|finance|map:/)
  const [turn, decision] = logged.trim().split('\n').map(row => JSON.parse(row))
  assert.equal(turn.turn, result.id)
  assert.equal(turn.memory.labels[0].replaces, 1)
  assert.deepEqual(turn.memory.labels[0].quote, [0, text.length])
  assert.equal(turn.checked[0].replaces, turn.candidates[0])
  assert.ok(turn.checked[0].replaces)
  assert.equal(turn.saved[0], memory.facts()[0]!.id)
  assert.equal(decision.card, turn.cards[0].id)
  await moneyChat(memory, 'password: private-test-placeholder', [])
  assert.equal(readFileSync(trace, 'utf8'), logged)
  delete process.env.ALRAI_TRACE
  memory.forget(memory.facts()[0]!.id)
  assert.equal(existsSync(trace), false)
})
