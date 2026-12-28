import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setClock } from '@alrai/kit'
import { money } from '@alrai/money'
import { run } from './run.ts'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-money-'))
  const original = { ALRAI_HOME: process.env.ALRAI_HOME, ALRAI_NOW: process.env.ALRAI_NOW, TZ: process.env.TZ }
  process.env.ALRAI_HOME = home
  delete process.env.ALRAI_NOW
  process.env.TZ = 'America/Los_Angeles'
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  })
  setClock(home, '2027-03-01T00:15:00Z') // Still February 28 locally.
  return home
}

test('identical rows both count, re-imports do not, and totals stay exact by currency through today', async t => {
  const home = fixture(t)
  const file = join(home, 'bank.csv')
  writeFileSync(file, `Date,Amount,Currency,Party
2027-01-31,500,USD,Outside
2027-02-01,"90,071,992,547,409.91",USD,Northwind
2027-02-27,0.10,USD,Northwind
2027-02-28,0.20,USD,Northwind
2027-02-28,0.20,USD,Northwind
2027-02-28,-49.99,EUR,Tools
2027-02-28,12.345,IQD,Studio
2027-02-28,101,JPY,Northwind
2027-03-01,500,USD,Outside`)
  const confirm = async () => JSON.parse(await run(['money', 'import', file, '--positive', 'in', '--confirm', '--json']))
  assert.deepEqual(await confirm(), { imported: 9, duplicates: 0 })
  assert.deepEqual(await confirm(), { imported: 0, duplicates: 9 })
  const rows = money(home, { command: 'totals', soFar: true })
  assert.deepEqual(rows.map(row => [row.currency, row.netMinor, row.net]), [
    ['EUR', '-4999', '-49.99'], ['IQD', '12345', '12.345'], ['JPY', '101', '101'],
    ['USD', '9007199254741041', '90071992547410.41'],
  ])
  assert.deepEqual(money(home, { command: 'totals', month: '2027-02' }), rows)
  const day = money(home, { command: 'totals', from: '2027-02-28', to: '2027-02-28', by: 'party' })
  assert.deepEqual(day.filter(r => r.party === 'Northwind').map(r => [r.currency, r.income]), [['JPY', '101'], ['USD', '0.40']])
})

test('overlapping exports match each saved entry once and add only the remaining rows', t => {
  const home = fixture(t)
  const csv = (first: number, last: number) => ['Date,Amount,Currency',
    ...Array.from({ length: last - first + 1 }, (_, i) => `2027-02-${String(first + i).padStart(2, '0')},-3.50,EUR`),
  ].join('\n')
  assert.equal(money(home, { command: 'import', positive: 'in', csv: csv(1, 10) }).imported, 10)
  assert.deepEqual(money(home, { command: 'import', positive: 'in', csv: csv(5, 15) }), { imported: 5, duplicates: 6 })
  assert.deepEqual(money(home, { command: 'list' }).map(row => Number(row.day.slice(-2))),
    Array.from({ length: 15 }, (_, i) => i + 1))
  const twoCoffees = csv(15, 15) + '\n2027-02-15,-3.50,EUR'
  assert.deepEqual(money(home, { command: 'import', positive: 'in', csv: twoCoffees, keep: '3' }), { imported: 1, duplicates: 1 })

  // Some banks restart their sequence each month. Either a new amount or direction matters.
  const statement = (day: string, a: string, b: string) => money(home, { command: 'import', positive: 'in',
    csv: `Date,Amount,Currency,Transaction ID\n${day},${a},USD,1\n${day},${b},USD,2` })
  assert.equal(statement('2027-01-19', '10.00', '-25.00').imported, 2)
  assert.equal(statement('2027-02-19', '10.01', '25.00').imported, 2)
  assert.equal(statement('2027-02-19', '10.01', '25.00').imported, 0)
})

test('a bank statement after manual entries does not double February income and spending', t => {
  const home = fixture(t)
  for (const [day, direction, amount, party] of [
    ['01', 'in', '4200', 'Fieldwork Media GmbH'], ['01', 'out', '890', 'River Street Studio'],
    ['04', 'out', '68.20', 'Deutsche Bahn'], ['05', 'out', '1249', 'Foto Meyer'],
    ['17', 'in', '95', 'Patreon'], ['18', 'out', '629.15', 'Other expenses'],
  ] as const) {
    money(home, { command: 'add', day: '2027-02-' + day, currency: 'EUR', direction, amount, party,
      note: party === 'Patreon' ? '' : 'Logged by hand' })
  }
  const csv = `Date,Amount,Currency,Payee
2027-02-01,4200,EUR,Fieldwork Media GmbH
2027-02-01,-890,EUR,River Street Studio
2027-02-04,-68.20,EUR,Deutsche Bahn
2027-02-05,-1249,EUR,Foto Meyer
2027-02-14,-23.18,EUR,Edeka
2027-02-17,95,EUR,Patreon
2027-02-18,184.60,EUR,Payout
2027-02-19,-13.90,EUR,Tools
2027-02-20,-9.99,EUR,Hosting`
  assert.deepEqual(money(home, { command: 'import', positive: 'in', csv }), { imported: 4, duplicates: 5 })
  const [total] = money(home, { command: 'totals', month: '2027-02' })
  assert.deepEqual([total?.income, total?.spending], ['4479.60', '2883.42'])
  const late = money(home, { command: 'preview', positive: 'in', csv: 'Date,Amount,Currency,Payee\n2027-02-08,-1249,EUR,Photo store\n2027-02-08,-1249,EUR,Photo store' })
  assert.ok('rows' in late)
  assert.equal(late.duplicates, 1)
  assert.equal(late.skipped, 0)
  assert.equal(late.rows[0]?.match?.party, 'Foto Meyer')
})

test('equal payments to different shops need review while a longer bank name still matches', t => {
  const home = fixture(t)
  money(home, { command: 'add', day: '2027-02-10', direction: 'out', amount: '23.18', currency: 'EUR', party: 'Edeka' })
  const statement = (name: string) => `Date,Amount,Currency,Payee\n2027-02-10,-23.18,EUR,${name}`
  const preview = money(home, { command: 'preview', positive: 'in', csv: statement('Rewe') })
  assert.ok('rows' in preview)
  assert.equal(preview.rows[0]?.match?.party, 'Edeka')
  assert.equal(preview.rows[0]?.exact, false)
  assert.equal(preview.skipped, 0)
  assert.equal(money(home, { command: 'import', positive: 'in', csv: statement('EDEKA Market') }).imported, 0)
  assert.equal(money(home, { command: 'import', positive: 'in', csv: statement('Rewe'), keep: '2' }).imported, 1)
  assert.equal(money(home, { command: 'totals' })[0]?.spending, '46.36')
})

test('renaming a payee preserves the same bank row without auto-skipping a reused ID on another day', t => {
  const home = fixture(t)
  const csv = 'Date,Amount,Currency,Payee,Transaction ID\n2027-02-01,-10,EUR,AMZN MKTP DE,\n2027-02-01,-20,EUR,AMZN MKTP DE,123'
  const input = { command: 'import', positive: 'in', csv } as const
  money(home, input)
  for (const { id, version } of money(home, { command: 'list' }))
    money(home, { command: 'edit', id, version, party: 'Amazon' })
  assert.deepEqual(money(home, input), { imported: 0, duplicates: 2 })
  const next = money(home, { command: 'preview', positive: 'in', csv: csv.replaceAll('02-01', '02-02') })
  assert.ok('rows' in next)
  assert.deepEqual(next.pending, [2, 3])
})

test('equal purchases delayed by one to three days can move to another saved match', t => {
  const home = fixture(t)
  const day = (n: number) => '2027-02-' + String(n).padStart(2, '0')
  for (const gap of [1, 2, 3, 7]) for (const delay of [1, 2, 3]) {
    const folder = join(home, gap + '-' + delay)
    const days = Array.from({ length: gap === 7 ? 4 : 5 }, (_, i) => 1 + gap * i)
    for (const n of days) money(folder, { command: 'add', day: day(n), amount: '4.50', direction: 'out', currency: 'EUR' })
    const csv = ['Date,Amount,Currency', ...days.map(n => day(n + delay) + ',-4.50,EUR')].join('\n')
    const result = money(folder, { command: 'preview', csv, positive: 'in' })
    assert.ok('rows' in result)
    assert.equal(result.duplicates, days.length)
    assert.equal(new Set(result.rows.map(row => row.match?.id)).size, days.length)
  }
})

test('undo then import matches the live hand entry and adds only the undone payment', t => {
  const home = fixture(t)
  const payment = { command: 'add', day: '2027-02-01', amount: '100', currency: 'EUR', direction: 'out', party: 'Hand' } as const
  const live = money(home, payment)
  const copy = money(home, payment)
  money(home, { command: 'delete', id: copy.id, version: copy.version })
  const input = { positive: 'in', csv: 'Date,Description,Amount,Currency\n2027-02-01,HAND,-100,EUR\n2027-02-02,B,-6,EUR' } as const
  const first = money(home, { command: 'preview', ...input })
  assert.ok('rows' in first)
  const result = money(home, { command: 'import', ...input, review: first.review })
  money(home, { command: 'undoImport', ids: result.ids! })
  const again = money(home, { command: 'preview', ...input })
  assert.ok('rows' in again)
  assert.deepEqual(again.rows.map(row => row.match?.id), [live.id, undefined])
  money(home, { command: 'import', ...input, review: again.review })
  assert.equal(money(home, { command: 'totals' })[0]?.spending, '106.00')
})

test('refunds keep their sign in withdrawals-only and deposits-only files', t => {
  const home = fixture(t)
  const payment = (currency: string, balance: string, refund: string) => {
    money(home, { command: 'add', direction: 'in', amount: balance, currency })
    money(home, { command: 'import', positive: 'in', refunds: '2', currency,
      csv: 'Date,Description,Amount\n2027-02-01,Refund,' + refund })
    return money(home, { command: 'totals' }).find(total => total.currency === currency)?.net
  }
  assert.equal(payment('EUR', '990', '-100'), '890.00')
  assert.equal(payment('USD', '400', '40'), '440.00')
})

test('a card statement with positive purchases and negative refunds reduces spending once', t => {
  const home = fixture(t)
  const csv = 'Date,Description,Amount\n04/26/2027,Flights,300.00\n04/27/2027,Flights credit,-40.00\n04/28/2027,Payment,-260.00'
  money(home, { command: 'import', csv, currency: 'EUR', positive: 'out', refunds: '3', transfers: '4' })
  const [total] = money(home, { command: 'totals' })
  assert.deepEqual([total?.income, total?.spending, total?.net], ['0.00', '260.00', '-260.00'])
})

test('refunds reverse the correct side, transfers and plans do not affect completed totals', t => {
  const home = fixture(t)
  const add = { command: 'add', currency: 'EUR', category: 'work' } as const
  money(home, { ...add, direction: 'in', amount: '100' })
  money(home, { ...add, direction: 'out', amount: '40' })
  money(home, { ...add, direction: 'in', kind: 'refund', amount: '4.99' })
  money(home, { ...add, direction: 'out', kind: 'refund', amount: '15' })
  money(home, { ...add, direction: 'in', kind: 'transfer', amount: '90' })
  money(home, { ...add, direction: 'out', kind: 'transfer', amount: '20' })
  money(home, { ...add, direction: 'in', status: 'planned', amount: '300' })
  const rows = money(home, { command: 'totals', by: 'category' })
  assert.deepEqual(rows.map(r => [r.category, r.incomeMinor, r.spendingMinor, r.netMinor]), [['work', '8500', '3501', '4999']])

  money(home, { ...add, direction: 'out', amount: '100', party: 'Rent', status: 'planned' })
  const payment = 'Date,Amount,Currency,Party,Category\n2027-02-28,-100.00,EUR,Rent,work'
  assert.equal(money(home, { command: 'import', positive: 'in', csv: payment }).imported, 1)
  assert.equal(money(home, { command: 'import', positive: 'in', csv: payment }).imported, 0)
  assert.equal(money(home, { command: 'totals' })[0]?.spending, '135.01')
})

test('a card with only positive purchases cannot reuse a mixed statement’s direction', t => {
  const home = fixture(t)
  const bank = 'Date,Amount,Currency,Payee\n2027-03-01,680.00,EUR,Fieldwork\n2027-03-02,-17.00,EUR,Printer'
  const card = 'Date,Amount,Currency,Payee\n2027-03-04,35.00,EUR,Lens shop\n2027-03-05,9.99,EUR,Cloud storage'
  money(home, { command: 'import', csv: bank, positive: 'in' })
  const question = money(home, { command: 'preview', csv: card })
  assert.ok('needs' in question && question.needs === 'positive')
  assert.throws(() => money(home, { command: 'import', csv: card }), /purchases/)
  money(home, { command: 'import', csv: card, positive: 'out' })
  const [total] = money(home, { command: 'totals' })
  assert.deepEqual([total?.income, total?.spending], ['680.00', '61.99'])
})

test('a confirmed statement replaces older date and direction choices with the conventions it proves', t => {
  const home = fixture(t)
  const bank = (rows: string) => 'Date;Payee;Amount;Currency;Direction\n' + rows
  money(home, { command: 'import', dateOrder: 'mdy', positive: 'out',
    csv: bank('02.03.2027;Cafe;5,10;EUR;\n02.04.2027;Paper;-2,00;EUR;') })
  const march = bank('08.03.2027;Rossmann;-7,35;EUR;out\n25.03.2027;Meadow Books;120,00;EUR;in')
  const april = bank('05.04.2027;Rossmann;-3,10;EUR;\n06.04.2027;Meadow Books;60,00;EUR;')
  money(home, { command: 'preview', csv: march })
  const before = money(home, { command: 'preview', csv: april })
  assert.ok('rows' in before)
  assert.equal(before.rows[0]?.day, '2027-05-04')
  money(home, { command: 'import', csv: march })
  const after = money(home, { command: 'preview', csv: april })
  assert.ok('rows' in after)
  assert.equal(after.rows[0]?.day, '2027-04-05')
  assert.equal(after.rows[0]?.direction, 'out')
})

test('even confirm cannot bypass unclear dates or amounts, and choosing both still only previews', async t => {
  const home = fixture(t)
  const file = join(home, 'bank.csv')
  writeFileSync(file, 'Date;Amount;Currency\n03/04/2027;1.234;EUR\n')
  const args = ['money', 'import', file, '--json']
  await assert.rejects(run([...args, '--confirm']), /--date-order/)
  args.push('--date-order', 'dmy')
  await assert.rejects(run([...args, '--confirm']), /--decimal/)
  args.push('--decimal', 'comma')
  await assert.rejects(run([...args, '--confirm']), /--positive/)
  args.push('--positive', 'in')
  const preview = JSON.parse(await run(args))
  assert.equal(preview.rows[0].day, '2027-04-03')
  assert.equal(preview.rows[0].amountMinor, '123400')
  assert.deepEqual(money(home, { command: 'list' }), [])
  assert.equal(existsSync(join(home, 'money')), false)
  assert.equal(JSON.parse(await run([...args, '--confirm'])).imported, 1)
  assert.equal(money(home, { command: 'list' })[0]?.amountMinor, '123400')
})

function payment(quote: string, amount: string, person: string) {
  return { quote, text: quote, amount, person, action: 'new', kind: 'income', about: 'map:business/finance/income' }
}

const income = (party: string, amount: string) => '[PLUGIN]' + JSON.stringify({
  plugin: 'money', command: 'add', args: { party, amount, direction: 'in' }
})

async function say(message: string, answers: string[], facts: object[], request = '', correction = false) {
  return run(['chat', message, '--session', 'payments'], {
    async complete(task) {
      if (task === 'chat') return answers.shift() ?? 'OK.'
      return JSON.stringify({ type: correction ? 'correction' : request ? 'mixed' : 'statement',
        operation: request ? 'recall' : 'remember', facts, request })
    }
  })
}

test('chat keeps the draft, both payments and the debt when a command is missed', async t => {
  const home = fixture(t)
  await run(['map', 'set', 'business/finance', 'Currency: EUR'])
  await run(['deals', 'client-add', 'Acme'])
  const first = payment('Nike paid me 500 today', '500', 'Nike')
  const task = 'Write a thank-you note.'
  const answer = await say(first.quote + '. ' + task, ['[DRAFT] Thank you, Nike!'], [first], task)
  assert.match(answer, /Thank you, Nike!/)
  const a = payment('Acme paid me 300', '300', 'Acme')
  const b = payment('Adidas paid me 300', '300', 'Adidas')
  const due = { ...payment('Acme still owes me 1500 for the video', '1500', 'Acme'), kind: 'unpaid', action: 'add' }
  await say([a.quote, b.quote, due.quote].join('. '), [income('Acme', '300')], [a, b, due])
  const pending = money(home, { command: 'pending' })
  assert.equal(pending.length, 3)
  for (const p of pending) await run(['money', 'approve', p.id])
  assert.deepEqual(money(home, { command: 'list' }).map(e => e.party).sort(), ['Acme', 'Adidas', 'Nike'])
  const debts = JSON.parse(await run(['deals', 'pending', '--json']))
  assert.equal(debts.length, 1)
  assert.match(debts[0].summary, /1,500.00 EUR/)
  assert.deepEqual(JSON.parse(await run(['memory', 'suggestions', '--json'])), [])
})

test('chat identifies the earlier payment on a pending payer correction and an approved retelling', async t => {
  const home = fixture(t)
  await run(['map', 'set', 'business/finance', 'Currency: EUR'])
  const first = payment('Nike paid me 500 today', '500', 'Nike')
  await say(first.quote, [income('Nike', '500')], [first])
  const correction = 'It was Adidas'
  const reply = await say(correction, [income('Adidas', '500')],
    [{ ...payment(correction, '500', 'Adidas'), action: 'correction' }], '', true)
  assert.match(reply, /Nike.*cancel/i)
  const pending = money(home, { command: 'pending' })
  assert.equal(pending.length, 2)
  for (const p of pending) await run(['money', p.summary.includes('Nike') ? 'cancel' : 'approve', p.id])
  const repeated = payment('Adidas paid me 500 today', '500', 'Adidas')
  assert.match(await say(repeated.quote, ['OK.'], [repeated]), /Adidas.*cancel/i)
  assert.equal(money(home, { command: 'list' }).length, 1)
})

test('a part payment flags the existing deal before the remaining amount can be counted twice', async t => {
  const home = fixture(t)
  await run(['map', 'set', 'business/finance', 'Currency: EUR'])
  await run(['deals', 'client-add', 'Nike'])
  await run(['deals', 'add', 'Video', '--client', 'Nike', '--stage', 'delivered', '--value', '2000', '--currency', 'EUR'])
  const paid = { ...payment('Nike paid 500 today', '500', 'Nike'), action: 'partial' }
  const due = { ...payment('1500 is still open', '1500', 'Nike'), kind: 'unpaid', action: 'add' }
  const reply = await say(paid.quote + ', ' + due.quote, [income('Nike', '500')], [paid, due])
  assert.equal(money(home, { command: 'pending' }).length, 1)
  assert.match(reply, /Nike.*Video.*2,000\.00 EUR.*cancel/i)
})
