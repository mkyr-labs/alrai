import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chat } from '@alrai/assistant'
import { localDay, readPage, setClock, writePage } from '@alrai/kit'
import { Memory } from './index.ts'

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

test('totals use stored amounts by period and currency, never numbers in descriptions', async t => {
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
  const result = await chat(memory, 'January 2026', 'test', extraction([], 'expense', '2026-01-01', '2026-01-31'))
  assert.match(result.answer, /£35\b/)
  assert.match(result.answer, /\$20\b/)
  assert.doesNotMatch(result.answer, /999|700|£63|£50|£300/)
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

test('income totals respect inclusive ranges, rolling windows and quarters and ask about unknown periods', async t => {
  const { memory, home } = fixture(t)
  for (const [day, amount] of [['2026-11-10', '100'], ['2027-03-10', '10'], ['2027-04-10', '20'], ['2027-05-10', '5']] as const) {
    setClock(home, day)
    const text = 'Received £' + amount + ' today.'
    await moneyChat(memory, text, [payment(text, amount, 'today')])
  }
  setClock(home, '2027-05-19')
  for (const [period, total] of [
    ['since March', '£35'], ['from March to May', '£35'], ['in March and April', '£30'],
    ['between 10 April and 10 May', '£25'], ['in the last 30 days', '£5'], ['this quarter', '£25'],
    ['in Q1 2027', '£10'], ['im 1. Quartal 2027', '£10']
  ] as const) {
    const result = await moneyChat(memory, 'How much did I earn ' + period + '?', [])
    assert.equal(result.answer.split('\n')[0], 'Net ' + total, period)
  }
  const fifth = 'Received £9 on 5 May.'
  await moneyChat(memory, fifth, [payment(fifth, '9', '5 May')])
  const result = await moneyChat(memory, 'How much did I earn on the 5th of May?', [], { period: '5th of May' })
  assert.equal(result.answer.split('\n')[0], 'Net £9')
  for (const period of ['during the trip', 'up to March 2027', 'in spring 2027', 'im Winter 2026']) {
    const unknown = await moneyChat(memory, 'How much did I earn ' + period + '?', [], { period })
    assert.match(unknown.answer, /\?$/, period)
    assert.doesNotMatch(unknown.answer, /£/)
  }
})

test('period totals use the party in the approved line and only matching IDs for a topic', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-02-15')
  for (const [amount, when] of [['1200', 'Feb 2'], ['1500', 'Feb 10']] as const) {
    const text = 'northwind paid ' + amount + ' usd on ' + when
    await moneyChat(memory, text, [payment(text, amount, when)])
    memory.decide(memory.suggestions()[0]!.id, 'accept', 'Northwind paid $' + amount + ' on ' + when)
  }
  const sponsor = await moneyChat(memory, 'how much has northwind paid me in february in total', [],
    { scope: 'party', subject: 'Northwind Markets', period: 'February 2027' })
  assert.equal(sponsor.answer.split('\n')[0], 'Net $2,700')
  for (const [amount, when] of [['1800', 'Jan 28'], ['2400', 'Feb 8']] as const) {
    const text = 'Harbor Prop paid ' + amount + ' usd on ' + when
    await moneyChat(memory, text, [payment(text, amount, when)])
  }
  const matches = memory.facts().filter(f => f.text.includes('Harbor')).map(f => f.id)
  const payouts = await moneyChat(memory, 'what have my prop firm payouts added up to in q1 so far', [],
    { scope: 'topic', subject: 'prop firm', period: 'Q1 2027', matches }, '[INCOME]')
  assert.equal(payouts.answer.split('\n')[0], 'Net $4,200')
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
  assert.match(spend.answer, /^\$95\nIncluding unconfirmed charges: \$95 \/ €24/)
  assert.doesNotMatch(spend.answer, /book/)
})

test('a price and unit sales in one message produce dated gross and net receipts', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-02-01')
  const price = 'i sell a course called gold rules, its 149 usd'
  const sold = 'january i sold 6 of them'
  await moneyChat(memory, price + '. ' + sold, [payment(price, '149', '', 'rate'),
    { ...payment(sold, '149', 'january'), quantity: '6' }])
  const rate = memory.facts().find(f => f.kind === 'rate')!
  const next = 'sold 3 courses today'
  await moneyChat(memory, next, [{ ...payment(next, '149', 'today'), quantity: '3', price: rate.id }])
  setClock(home, '2027-02-06')
  const refund = 'processed the refund today, 149 usd back to the buyer'
  await moneyChat(memory, refund, [payment(refund, '149', 'today', 'return')])
  const query = { scope: 'topic', subject: 'course', matches: memory.facts().map(f => f.id) }
  const gross = await moneyChat(memory, 'how many courses did i sell in january and what was that worth gross', [],
    { ...query, operation: 'gross' })
  assert.equal(gross.answer.split('\n')[0], 'Gross $894')
  const net = await moneyChat(memory, 'whats my course net for q1 so far, january plus february', [], query)
  assert.equal(net.answer.split('\n')[0], 'Net $1,192')
  assert.match(net.answer, /−\$149/)
  const beforeRefunds = await moneyChat(memory, 'gross for q1?', [], { ...query, operation: 'gross' })
  assert.equal(beforeRefunds.answer.split('\n')[0], 'Gross $1,341')
  assert.doesNotMatch(beforeRefunds.answer, /refund/)
  assert.equal(memory.facts().filter(f => f.kind === 'payment').length, 3)
})

test('a stated sale total is counted once, and a monthly recap never doubles daily sales', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-05-19')
  const price = 'The course is £149.'
  await moneyChat(memory, price, [payment(price, '149', '', 'rate')])
  const rate = memory.facts()[0]!.id
  for (const [text, key, price] of [['Sold 3 courses today, £447.', 'sold', rate],
    ['Sold 3 courses today for £447 in total.', 'sales_today', '']] as const) {
    await moneyChat(memory, text, [{ ...payment(text, '447', 'today'), quantity: '3', key, price }])
  }
  assert.deepEqual(memory.facts().filter(f => f.kind === 'payment').map(f => f.amount), ['44700'])
  const two = 'Sold two courses today.'
  await moneyChat(memory, two, [{ ...payment(two, '', 'today'), quantity: '2', price: rate }])
  const recap = 'So that makes 5 courses sold in May.'
  const result = await moneyChat(memory, recap, [{ ...payment(recap, '', 'in May'), quantity: '5', price: rate }])
  assert.match(result.notice!, /overlap/)
  assert.match((await moneyChat(memory, 'How much did I earn in May?', [])).answer, /£745/)
})

test('monthly sales cover only the days reported and a changed label does not duplicate them', async t => {
  const { memory, home } = fixture(t)
  setClock(home, '2027-05-19')
  const price = 'The course is £149.'
  const sale = 'I sold 6 this month.'
  await moneyChat(memory, price + ' ' + sale, [payment(price, '149', '', 'rate'),
    { ...payment(sale, '149', 'this month'), quantity: '6', key: 'sales' }])
  const repeat = 'Again, I sold 6 courses this month.'
  await moneyChat(memory, repeat, [{ ...payment(repeat, '', 'this month'), quantity: '6', key: 'course sales',
    price: memory.facts().find(f => f.kind === 'rate')!.id }])
  for (const period of ['this month so far', 'this year so far', 'in the last 30 days']) {
    const result = await moneyChat(memory, 'How much did I earn ' + period + '?', [])
    assert.match(result.answer.split('\n')[0]!, /£894/)
    assert.match(result.answer, /2027-05-01 to 2027-05-19/)
  }
  const partial = await moneyChat(memory, 'How much did I earn in the last 7 days?', [])
  assert.match(partial.answer, /only part/)
  assert.doesNotMatch(partial.answer, /£/)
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
  assert.equal(memory.suggestions()[0]?.afterText, first)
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

test('category totals classify same-turn payments and never add a truncated list', async t => {
  const { memory } = fixture(t)
  const figma = 'Paid Figma £50 today.'
  await moneyChat(memory, figma, [payment(figma, '50', 'today', 'expense')])
  const canva = 'Paid Canva £30 today.'
  const train = 'Train ticket £15.'
  const request = 'What did I spend on software this month?'
  const query = { operation: 'expense', scope: 'topic', subject: 'software' }
  const result = await moneyChat(memory, [canva, train, request].join(' '), [
    { ...payment(canva, '30', 'today', 'expense'), matchesTopic: true },
    { ...payment(train, '15', '', 'expense'), matchesTopic: false }
  ], { ...query, type: 'mixed', request, matches: ['1'] }, '[EXPENSE]')
  assert.equal(result.answer.split('\n')[0], '£80')
  for (let i = 1; i <= 28; i++) {
    const text = 'Software tool number ' + i + ' cost £' + i + ' today, paid by card on the business account.'
    await moneyChat(memory, text, [{ ...payment(text, String(i), 'today', 'expense'), key: 'tool' + i }])
  }
  const ask = (message: string) => chat(memory, message, 'money', {
    async complete(task, prompt) {
      if (task === 'chat') return 'You bought several tools.'
      const { known } = JSON.parse(prompt.split('\n').at(-1)!)
      const matches = known.filter((f: { text: string }) => f.text.includes('tool number')).map((f: { id: string }) => f.id)
      return JSON.stringify({ ...query, type: 'question', matches, facts: [] })
    }
  })
  assert.equal((await ask(request)).answer.split('\n')[0], '£406')
  assert.doesNotMatch((await ask('My total for software tools')).answer, /£/)
})

test('category answers survive and mixed totals include the payment just reported', async t => {
  const { memory } = fixture(t)
  for (const [quote, amount] of [['£45 on train tickets', '45'], ['£300 on a camera', '300']] as const) {
    await moneyChat(memory, quote, [payment(quote, amount, '', 'expense')])
  }
  const answer = '£45 on train tickets.'
  for (const subject of ['', 'train tickets']) {
    const result = await moneyChat(memory, 'How much did I spend on train tickets?', [],
      { operation: 'expense', subject }, answer)
    assert.equal(result.answer, answer)
  }
  const quote = 'Paid £20 for tape today.'
  const request = 'What have I spent this month?'
  const result = await moneyChat(memory, quote + ' ' + request, [payment(quote, '20', 'today', 'expense')],
    { type: 'mixed', request, operation: 'expense', scope: 'all' })
  assert.equal(result.answer.split('\n')[0], '£365')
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
  assert.equal((await moneyChat(memory, 'How much did Nova pay?', [], { subject: 'Nova' })).answer.split('\n')[0], 'Net £450')
  assert.equal(memory.suggestions()[0]?.beforeText, quote)
  await correct('Nova did not pay me.', '', '', 'remove')
  assert.doesNotMatch((await moneyChat(memory, 'How much have I earned?', [])).answer, /£/)
  assert.equal(memory.suggestions()[0]?.action, 'remove')
  const undated = 'I got £420 from Fenn last week.'
  await moneyChat(memory, undated, [{ ...payment(undated, '420', 'last week'), person: 'Fenn' }])
  const change = 'It was Friday, and it was £450.'
  await moneyChat(memory, change, [{ ...payment(change, '450', 'Friday'), action: 'change',
    replaces: memory.facts().find(f => f.kind === 'undated')!.id }], { type: 'correction' })
  const result = await moneyChat(memory, 'How much did I earn in May?', [])
  assert.match(result.answer, /^Net £450\n• 2027-05-14 .*Fenn/)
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
  const total = await moneyChat(memory, 'How much have I spent?', [], { operation: 'expense', scope: 'all' })
  assert.equal(total.answer.split('\n')[0], 'Net £20')
  assert.match(total.answer, /−£50/)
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

test('ordinary words next to numbers keep the member currency while a familiar lowercase code works', async t => {
  const { memory } = fixture(t)
  const seed = 'Nova paid me £100 today.'
  await moneyChat(memory, seed, [payment(seed, '100')])
  for (const [q, amount] of [['paid 45 for all 3 lights', '45'], ['bought the top 5 presets for 20', '20'],
    ['try 2 of the lens cost me 60', '60']] as const) {
    await moneyChat(memory, q, [payment(q, amount, '', 'expense')])
  }
  assert.deepEqual(memory.facts().map(f => f.currency), ['GBP', 'GBP', 'GBP', 'GBP'])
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

test('a provider repeat on a later payment date still counts as a second transfer', async t => {
  const { memory, home } = fixture(t)
  const quote = 'Nova paid me £500 today.'
  await moneyChat(memory, quote, [{ ...payment(quote, '500', 'today'), person: 'Nova' }])
  setClock(home, '2026-01-08')
  const again = 'Nova paid me £500 again today.'
  const repeat = { ...payment(again, '500', 'today'), person: 'Nova', action: 'repeat', replaces: '1' }
  await moneyChat(memory, again, [repeat])
  await moneyChat(memory, again, [repeat])
  const result = await moneyChat(memory, 'How much did I earn this month?', [])
  assert.equal(result.answer.split('\n')[0], 'Net £1,000')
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

test('dismissing Map edits keeps payments, corrections and refunds, including in a mixed message', async t => {
  const { memory } = fixture(t)
  const paid = 'Nova paid me £500 today.'
  const detail = 'My editor is Ines.'
  await moneyChat(memory, paid + ' ' + detail, [payment(paid, '500', 'today'), payment(detail, '', '', 'detail')])
  const dismiss = () => memory.decide(memory.suggestions()[0]!.id, 'reject')
  dismiss()
  dismiss()
  for (const context of [memory.recent('money', true), memory.episodes(true), memory.episodes()]) {
    assert.match(JSON.stringify(context), /Nova/)
    assert.match(JSON.stringify(context), /Ines/)
  }
  const corrected = 'Actually Nova paid £450.'
  await moneyChat(memory, corrected, [{ ...payment(corrected, '450'), action: 'change',
    replaces: memory.facts().find(f => f.kind === 'payment')!.id }], { type: 'correction' })
  dismiss()
  const refund = 'Refunded one buyer £149 today.'
  await moneyChat(memory, refund, [payment(refund, '149', 'today', 'return')])
  dismiss()
  assert.deepEqual(memory.facts().filter(f => f.kind === 'payment').map(f => f.amount), ['-14900', '45000'])
  assert.match((await moneyChat(memory, 'How much did I earn?', [])).answer, /£301/)
  assert.equal(memory.mapPages().length, 0)
})

test('a payment status question stays read-only and dismissing a Map line preserves the fact', async t => {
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
  assert.deepEqual(memory.visibleFacts().map(f => f.text), [charge, text])
  assert.match(JSON.stringify(memory.recall(charge).facts), /300/)
  await moneyChat(memory, charge, [payment(charge, '300', '', 'rate')])
  assert.equal(memory.suggestions().length, 0)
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
  assert.match(result.notice!, /amount/)
  assert.deepEqual(memory.facts().map(f => f.amount), ['8000', '150000', '7000', '20000'])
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
  const missed = await moneyChat(memory, 'Our deadline is Friday.', [fact('Our deadline is Monday.')])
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
