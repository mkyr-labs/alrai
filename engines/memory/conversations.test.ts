// Scripted provider turns, through both chat calls and the actual memory store.
// Each scenario has an isolated home. The dates are local, independent of the test machine.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chat } from '@alrai/assistant'
import { localDay, readPage, writePage } from '@alrai/kit'
import { Memory } from '@alrai/memory'
import { replayHome } from './replay-home.ts'

type Known = { text: string, id: string, kind: string, flow?: string, person?: string }
type Pick<T> = T | ((facts: Known[]) => T)
type Check = (label: string, ok: boolean, actual?: unknown) => void

function replay(name: string, count: number, run: (t: TestContext, check: Check) => Promise<void>) {
  test(name, async t => {
    const previous = process.env.ALRAI_NOW
    t.after(() => {
      if (previous === undefined) delete process.env.ALRAI_NOW
      else process.env.ALRAI_NOW = previous
    })
    let total = 0
    const failures: string[] = []
    await run(t, (label, ok, actual) => {
      total++
      if (!ok) failures.push(label + ' → ' + JSON.stringify(actual))
    })
    t.diagnostic(name + ' ' + (total - failures.length) + '/' + total)
    assert.equal(total, count)
    assert.deepEqual(failures, [])
  })
}

function trial(t: TestContext) {
  process.env.ALRAI_NOW = '2027-05-03T09:00'
  const { home, memory } = replayHome(t)
  const page = (address: string, text: string) => writePage(home, 'map:' + address, text)
  const accept = () => { for (const s of memory.suggestions()) memory.decide(s.id, 'accept') }
  async function send(day: number | string, message: string, facts: Pick<object[]> = [], data = {},
    draft: Pick<string> = 'OK', session = 'work', stream = false) {
    process.env.ALRAI_NOW = (typeof day === 'number' ? '2027-05-' + String(day).padStart(2, '0') : day) + 'T09:00'
    let preview = '', partial = ''
    const order = new Set<string>()
    const { answer } = await chat(memory, message, session, {
      async complete(task, prompt, _schema, _signal, onText) {
        const input = JSON.parse(prompt.split('\n').at(-1)!)
        if (task === 'chat') {
          const text = typeof draft === 'function' ? draft(input.context.facts) : draft
          if (stream) for (let i = 3; i < text.length + 3; i += 3) onText?.(text.slice(0, i))
          return text
        }
        order.add('memory')
        const rows = typeof facts === 'function' ? facts(input.known) : facts
        return JSON.stringify({ type: rows.length ? 'statement' : 'question', operation: 'remember', facts: rows, ...data })
      }
    }, {
      onPartial(text) { partial = text; order.add('partial') },
      onReply(text) { preview = text; order.add('reply') }
    })
    return { answer, preview, partial, order: [...order].join(' ') }
  }
  const ask = (q: string, draft: Pick<string>, labels = {}, session = 'exam') =>
    send(28, q, [], { operation: 'recall', scope: 'all', ...labels }, draft, session)
  return { home, memory, page, accept, send, ask }
}

type Trial = ReturnType<typeof trial>
function fact(text: string, amount = '', person = '', kind = 'income', when = '', extra = {}) {
  const page = kind === 'expense' ? 'spending' : kind === 'income' ? 'income' : 'other'
  return { text, quote: text, amount, kind, person, when, currency: '', about: 'map:finance/' + page,
    key: person || kind, action: 'add', ...extra }
}
function marker(op: string, subject: string, scope = 'topic', extra = {}) {
  return '[' + op + ']' + JSON.stringify({ subject, scope, matches: [], refund: false, total: false, unit: '', period: '', ...extra })
}
const includes = (...parts: string[]) => (text: string) => parts.every(part => text.includes(part))
const unknown = (text: string) => /confirmed price|unknown|don't know|don’t know/.test(text)
function both(check: Check, label: string, result: Awaited<ReturnType<Trial['ask']>>, ok: (text: string) => boolean) {
  check(label, [result.preview, result.answer].every(text => !!text && !/\[(INCOME|EXPENSE|PRICE)\]/.test(text) && ok(text)), result)
}

type Price = readonly [question: string, topic: string, amounts: string, unit?: string, matches?: string[]]
async function prices({ ask }: Trial, check: Check, cases: readonly Price[]) {
  for (const [q, subject, expected, unit = '', matches = []] of cases) {
    const r = await ask(q, marker('PRICE', subject, subject ? 'topic' : 'all', { unit, matches }), { operation: 'rate' })
    both(check, q + ' ' + matches, r, expected ? includes(...expected.split(' ')) : unknown)
  }
}
async function drafts({ ask }: Trial, check: Check, cases: readonly (readonly [string, string, string?])[], labels = {}) {
  for (const [q, text, expected] of cases) {
    const r = await ask(q, text, labels)
    both(check, q, r, expected === '' ? unknown : expected ? includes(expected) : s => s === text)
  }
}

type Rule = readonly [old: string, message: string, next: string, options?: {
  other?: string, pickOther?: boolean, omit?: boolean, line?: boolean, add?: boolean, exception?: boolean,
  targetOther?: boolean, about?: string
}]
async function rules(t: TestContext, check: Check, rows: readonly Rule[]) {
  for (const [old, message, next, options = {}] of rows) {
    const { memory, send, accept } = trial(t)
    const about = options.about ?? 'map:about/routine'
    const rule = (text: string) => fact(text, '', '', 'preference', '', { about, key: text.slice(0, 14).toLowerCase() })
    for (const line of [old, options.other]) if (line) await send(3, line, [rule(line)])
    accept()
    const pick = options.pickOther ? options.other : old
    await send(10, message, known => [{ ...rule(next), quote: message, action: options.add ? 'add' : 'change',
      key: 'x', replaces: options.omit ? '' : known.find(f => f.text === pick)?.id, oldLine: options.line ? old : '' }],
      { type: options.add ? 'statement' : 'correction' })
    const card = memory.suggestions()[0]
    const before = options.targetOther ? options.other : old
    const add = options.add || options.exception
    const retained = memory.facts().some(f => f.text === before)
    accept()
    const active = memory.facts().map(f => f.text)
    check(message, retained && card?.action === (add ? 'add' : 'change') && card.beforeText === (add ? '' : before) &&
      active.includes(next) && active.includes(before!) === !!add, { card, active })
  }
}

type Receipt = readonly [message: string, amount: string, expectedDay: number, options?: {
  add?: boolean, correction?: boolean, when?: string, extra?: [string, string], person?: string, noId?: boolean
}]
async function receipts(t: TestContext, check: Check, open: string, person: string, when: string, cases: readonly Receipt[],
  kind = 'income', first = 4, last = 12) {
  for (const [message, amount, day, opts = {}] of cases) {
    const { send, memory } = trial(t)
    await send(first, open, [fact(open, '', person, kind, when)])
    if (opts.extra) await send(5, opts.extra[0], [fact(opts.extra[0], '', opts.extra[1], kind, 'today')])
    const r = await send(last, message, known => [fact(message, amount, opts.person ?? person, kind, opts.when, {
      action: opts.add ? 'add' : 'change', replaces: opts.noId ? '' : known.find(f => f.text.includes(open))?.id
    })], { type: opts.correction ? 'correction' : 'statement' })
    const facts = memory.facts()
    const payments = facts.filter(f => f.kind === 'payment')
    const events = facts.filter(f => f.kind === 'event')
    const paid = payments[0]
    check(message, day ? payments.length === 1 && paid?.amount === amount + '00' &&
      localDay(paid.validFrom) === '2027-05-' + String(day).padStart(2, '0') &&
      events.length === Number(!!opts.extra) + Number(day === last) &&
      (day === first || events.some(f => localDay(f.validFrom).endsWith('-0' + first))) :
      !payments.length && events.length === 2 && r.answer.includes('Which payment'),
      facts.map(f => [f.kind, f.amount, f.person, localDay(f.validFrom)]))
  }
}

async function income({ ask }: Trial, check: Check,
  rows: readonly (readonly [question: string, subject: string, scope: string, period: string, expected: string, options?: object])[]) {
  for (const [q, subject, scope, period, expected, opts] of rows) {
    const r = await ask(q, marker('INCOME', subject, scope, { period, ...opts }), { operation: 'income', scope, subject, period })
    const matches = (s: string) => expected.split('|').some(option => includes(...option.split(' '))(s))
    // A numeric filter can get a brief acknowledgement before extraction.
    if (/\d/.test(q)) check(q, matches(r.answer), r)
    else both(check, q, r, matches)
  }
}

const reel = 'Brooklyn paid me for the reel edit today'
const photos = 'Çelik Kahve hat heute für die Fotos bezahlt'
const refund = 'gave Ines back 48 USD for the recipe course today'
const thankYou = '[SOCIAL] :)'

replay('review n6–n13', 131, async (t, check) => {
  const edits = trial(t)
  edits.page('business/prices', 'Video edit: €120\nBrand audit: €900\nI charge €75 per hour for coaching.\nTag cleanup: €40\nMembership costs $15 per month')
  await prices(edits, check, [
    ['How much do I charge for an edit?', 'edit', '120'], ['What do I ask for an audit?', 'audit', '900'],
    ['How much is a brand audit?', 'brand audit', '900'], ['What is my rate for an hour of coaching?', 'coaching', '75', 'hour'],
    ['How much is the tag cleanup?', 'tag cleanup', '40'], ['Was kostet ein Video edit?', 'Video edit', '120'],
    ['Combien coûte mon membership par mois ?', 'membership', '15', 'month'],
    ['How much is membership per year?', 'membership', '', 'year'], ['What do I charge for coaching each week?', 'coaching', '75']
  ])
  const emails = [
    ['Write an email to Brooklyn about coaching', 'Hi Brooklyn,\n\nMy coaching rate is €75 per hour. Shall we start?'],
    ['Write a pitch for Brooklyn, they want coaching next week', 'Hi Brooklyn,\n\nI have room next week. Coaching is €75 per hour.']
  ] as const
  const writing = trial(t)
  writing.page('business/prices', 'I charge €75 per hour for coaching.\nVideo edit: €120')
  await drafts(writing, check, [...emails,
    ['Draft a reply: they need coaching for one day', 'Thanks! Coaching is €75 per hour.'],
    ['Schreib eine Mail an Jonas über coaching nächste Woche', 'Hallo Jonas, coaching kostet €75 pro Stunde.'],
    ['Write an ad for my video edit', 'Video edit: €120. Book now!'],
    ['Plan my week with two coaching calls', 'Mon and Wed: coaching calls (€75 per hour).']
  ], { type: 'request' })
  const coaching = trial(t)
  const hourly = 'I charge 75 EUR per hour for coaching'
  await coaching.send(3, hourly, [fact(hourly, '75', '', 'rate', '', { key: 'coaching', about: 'map:business/rates' })])
  await drafts(coaching, check, emails, { type: 'request' })

  await rules(t, check, [
    ['Podcast records at 14:00 on Tuesdays.', 'we record the podcast at 15:30 on Tuesdays these days', 'Podcast records at 15:30 on Tuesdays.'],
    ['Bedtime is 23:00.', 'I go to bed at 22:15 lately', 'I go to bed at 22:15.'],
    ['Keine Anrufe vor 10:00.', 'Anrufe gehen jetzt ab 09:30', 'Anrufe ab 09:30.'],
    ['Ich poste um 18:00 Uhr.', 'ich poste jetzt immer um 19:00', 'Ich poste um 19:00 Uhr.'],
    ['Je publie à 18h30.', 'je publie à 20h maintenant', 'Je publie à 20h.'],
    ['Gym is at 7am.', 'gym is at 6 now', 'Gym is at 6.'],
    ['Lunch break is 12:00 to 13:00.', 'lunch break is 12:30 to 13:00 now', 'Lunch break is 12:30 to 13:00.'],
    ['School pickup at 3pm.', 'I pick the kids up from school at 3:30pm now', 'School pickup at 3:30pm.'],
    ['Twitch stream starts at 8pm.', 'the YouTube stream now starts at 7pm', 'YouTube stream starts at 7pm.',
      { other: 'YouTube stream starts at 6pm.', targetOther: true }],
    ['Meditation at 06:45.', 'meditation at 06:30 now', 'Meditation at 06:30.', { other: 'Dog walk at 07:15.', pickOther: true }],
    ['Trading desk opens at 08:00.', 'Trading desk opens at 07:30 now', 'Trading desk opens at 07:30.', { omit: true, line: true }],
    ['Trading desk opens at 08:00.', 'Trading desk opens at 07:30 now', 'Trading desk opens at 07:30.', { omit: true }],
    ['I trade from 09:00 to 11:00.', 'on Fridays I trade from 09:00 to 10:00 only', 'On Fridays I trade from 09:00 to 10:00.', { exception: true }],
    ['Feierabend ist um 18:00.', 'ich mache jetzt um 17:00 Schluss', 'Schluss um 17:00.'],
    ['Dinner is at 19:00.', 'we eat at 20:00 now', 'We eat at 20:00.'],
    ['I wake up at 06:00.', 'my alarm is 05:30 now', 'Alarm at 05:30.'],
    ['Market review at 16:00.', 'I do my chart check at 17:00 now', 'Chart check at 17:00.'],
    ['Kids bedtime 20:00.', 'the kids go to bed at 20:30 now', 'Kids go to bed at 20:30.'],
    ['I post at 18:00.', 'on weekends I post at 11:00', 'On weekends I post at 11:00.', { exception: true }],
    ['Ich trainiere um 07:00.', 'samstags trainiere ich um 10:00', 'Samstags trainiere ich um 10:00.', { exception: true }],
    ['Monday stream at 20:00.', 'Monday gym is at 18:00 now', 'Monday gym at 18:00.', { other: 'Monday gym at 17:00.', targetOther: true }]
  ])
  const correction = { correction: true }
  const second: [string, string] = ['Brooklyn paid me for the reel edit today too', 'Brooklyn']
  await receipts(t, check, reel, 'Brooklyn', 'today', [
    ['ok found it, reel edit was $275', '275', 4, correction],
    ['Brooklyn sent 275 USD for that reel edit', '275', 4, correction],
    ['the bank app says Brooklyn’s reel edit = 275 USD', '275', 4, correction],
    ['Brooklyn paid me 500 USD for the podcast edit today', '500', 12, { when: 'today' }],
    ['Brooklyn paid me again, 500 USD for the second reel edit', '500', 12],
    ['Dimitri’s logo was 90 USD', '90', 5, { ...correction, extra: ['Dimitri paid me for the logo today', 'Dimitri'], person: 'Dimitri' }],
    ['the reel edit on the 5th was 310 USD', '310', 5, { ...correction, extra: second, when: 'the 5th' }],
    ['the reel edit was 310 USD', '310', 0, { ...correction, extra: second, noId: true }],
    ['Brooklyn paid me 500 USD for the podcast edit', '500', 12, { add: true }],
    ['Brooklyn paid me 500 USD for another reel', '500', 12, { add: true }],
    ['Brooklyn paid me 500 USD for the logo', '500', 12, { add: true }]
  ])
  await receipts(t, check, photos, 'Çelik Kahve', 'heute', [
    ['Die Fotos für Çelik Kahve waren 320 EUR', '320', 4, correction],
    ['Çelik Kahve: 320 EUR für die Fotos', '320', 4, correction],
    ['Çelik Kahve hat 200 EUR für neue Fotos überwiesen', '200', 12, { add: true }]
  ])
  await receipts(t, check, 'bought a ring light today', '', 'today', [
    ['the ring light was 64 EUR', '64', 4, correction], ['ring light receipt says 64 EUR', '64', 4, correction]
  ], 'expense')

  const offers = trial(t)
  offers.page('business/offers', 'Thumbnail pack: €60\nPodcast edit: €140')
  offers.page('finance/fixed-costs', 'Rent: €900\nInsurance: €85 per month')
  offers.page('business/plan', 'Income target: €5,000 per month')
  offers.page('life/car', 'Lease: €210')
  const paid = 'Brooklyn paid me 275 USD for the reel edit today'
  await offers.send(4, paid, [fact(paid, '275', 'Brooklyn', 'income', 'today')])
  offers.accept()
  for (const q of ['What are my prices?', 'Was sind meine Preise?']) {
    both(check, q, await offers.ask(q, marker('PRICE', '', 'all'), { operation: 'rate' }),
      s => includes('€60', '€140')(s) && !/900|€85|5,000|210|275/.test(s))
  }
  await prices(offers, check, [
    ['How much is a podcast edit?', 'podcast edit', '€140'], ['How much is podcast editing?', 'podcast editing', '€140'],
    ['What do I charge for thumbnails?', 'thumbnails', '€60']
  ])
  const refunds = trial(t)
  await refunds.send(4, refund, [fact(refund, '48', 'Ines', 'return', 'today')])
  await drafts(refunds, check, [
    ['What does the recipe course go for?', 'The recipe course goes for $48.', ''],
    ['¿Cuánto cuesta el curso de recetas (recipe course)?', 'El recipe course cuesta 48 USD.', ''],
    ['Write a caption for the recipe course', 'Cook along! My recipe course is $48.'],
    ['What did I give back for the recipe course?', 'You gave Ines back $48 for the recipe course.'],
    ['How much did I send Ines?', 'You sent Ines $48 for the recipe course.']
  ])
  both(check, 'refund lookup', await refunds.ask('How much did I refund Ines?',
    marker('EXPENSE', 'Ines', 'party', { refund: true }), { operation: 'expense' }), includes('Ines', '$48'))
  const digits = trial(t)
  const studio = 'Studio 54 paid me 610 EUR for photos today'
  await digits.send(4, studio, [fact(studio, '610', 'Studio 54', 'income', 'today')])
  for (const [q, period = '', recall = false] of [
    ['list the payments from Studio 54'], ['Zeig mir die Zahlungen von Studio 54'],
    ['give me all income since 1 May', 'since 1 May'], ['income for May 2027 please', 'May 2027'],
    ['income for May 2027 please'], ['payments over 500 EUR'], ['list the payments from Studio 54', '', true]
  ] as const) {
    const subject = q.includes('54') ? 'Studio 54' : ''
    const scope = subject ? 'party' : 'all'
    const result = await digits.ask(q, marker('INCOME', subject, scope, { period }), recall ?
      { operation: 'recall' } : { operation: 'income', scope, subject })
    check(q, result.answer.includes('610'), result)
  }
  const social = trial(t)
  for (const [type, keep, messages] of [
    ['statement', true, ["I'm vegan", "i'm pregnant!", 'no sugar please', 'ich bin Veganer', 'thanks! moving to Porto in June', 'thanks, dog died today']],
    ['statement', undefined, ['you rock', 'obrigado!', 'gracias, eres genial', 'haha nice one, thank you',
      "you're the best, thanks", 'appreciate it a lot', 'danke dir vielmals']],
    ['social', false, ["thanks, I'm deaf in one ear btw", 'hi! I have two kids now', 'love it!! I got engaged']]
  ] as const) {
    for (const m of messages) {
      const n = social.memory.facts().length, c = social.memory.suggestions().length
      await social.send(5, m, [fact(m, '', '', 'preference', '', { about: 'map:about/me' })], { type }, thankYou)
      check(m, (keep === undefined || social.memory.facts().length === n + Number(keep)) &&
        social.memory.suggestions().length === c, social.memory.suggestions())
    }
  }

  const dates = trial(t)
  for (const [day, m, amount, person] of [
    ['2027-03-12', 'Summer Okafor paid me 150 EUR for the spring lookbook today', '150', 'Summer Okafor'],
    ['2027-04-11', 'got 1140 EUR ad payout for March today', '1140', ''],
    [17, 'Ngũgĩ Prints paid me 90 EUR for posters today', '90', 'Ngũgĩ Prints'],
    [25, 'Ngũgĩ Prints paid me 410 EUR for the banner today', '410', 'Ngũgĩ Prints'],
    [27, 'Winter & Co paid me 75 EUR for a tag set today', '75', 'Winter & Co']
  ] as const) await dates.send(day, m, [fact(m, amount, person, 'income', 'today')])
  await income(dates, check, [
    ['What did I earn Tuesday to Thursday?', '', 'all', 'Tuesday to Thursday', '410 €75'],
    ['Was habe ich am Dienstag verdient?', '', 'all', 'am Dienstag', '410'],
    ['What did I earn last week?', '', 'all', 'last week', '€90'],
    ['Income in the past two weeks?', '', 'all', 'past two weeks', 'Which dates|410 €75 €90'],
    ['How much did I make in spring 2027?', '', 'all', 'spring 2027', 'Which dates'],
    ['What did Summer Okafor pay me?', 'Summer Okafor', 'party', '', '150'],
    ['What has Winter & Co paid me?', 'Winter & Co', 'party', '', '€75'],
    ['any payments from Winter & Co?', 'Winter & Co', 'party', '', '€75'],
    ['How much was my ad payout for March?', 'ad payout', 'topic', 'March', '1,140'],
    ['How much did I earn in March?', '', 'all', 'March', '150'],
    ['What did I make on the 25th?', '', 'all', 'on the 25th', '410'],
    ['How much did I earn Tuesday?', '', 'all', 'Tuesday', '410']
  ])
  const sponsor = trial(t)
  const original = 'Brooklyn paid me 300 USD for a sponsor video today', changed = 'sorry, Brooklyn paid 350 USD, not 300'
  await sponsor.send(4, original, [fact(original, '300', 'Brooklyn', 'income', 'today')])
  await sponsor.send(4, changed, [fact(changed, '350', 'Brooklyn', 'income', '', { action: 'change', replaces: '1' })], { type: 'correction' })
  await drafts(sponsor, check, [
    ['Write a sponsor pitch for a new brand', 'Hi! A sponsor video with me starts at $300. Want to talk?'],
    ['Give me 3 ideas for the sponsor video', '1. Unboxing\n2. A $300 challenge sponsor video\n3. Q&A'],
    ['What did Brooklyn pay?', 'Brooklyn paid $300 for the sponsor video.', '350']
  ])
  const posters = trial(t)
  const print = 'Ngũgĩ Prints paid me 90 EUR for posters today'
  await posters.send(4, print, [fact(print, '90', 'Ngũgĩ Prints', 'income', 'today')])
  for (const m of ['actually the posters were 95 EUR', 'es waren 95 EUR, nicht 90']) {
    const result = await posters.send(5, m, k => [fact(m, '95', 'Ngũgĩ Prints', 'income', '',
      { action: 'change', replaces: k.find(f => f.flow)?.id })], { type: 'correction' }, marker('INCOME', 'posters'))
    both(check, m, result, s => !s.includes('€90'))
  }

  const rates = trial(t)
  rates.page('business/offers', 'Podcast edit: €140\nReel: €220')
  const retouch = 'I charge 45 EUR per hour for retouching'
  await rates.send(3, retouch, [fact(retouch, '45', '', 'rate', '', { key: 'ret', about: 'map:business/offers' })])
  rates.accept()
  await prices(rates, check, [
    ['What do I charge for a podcast edit this year?', 'podcast edit', '140'],
    ['What are my prices this month?', '', '140 220 45'], ['Can you send me an overview of my prices?', '', '140 220 45'],
    ['What is my retouching rate for an hour?', 'retouching', '45', 'hour'], ['What do I charge an hour?', '', '45', 'hour'],
    ['Client wants the reel next week, what is my price?', 'reel', '220'], ['Was kostet ein Reel diese Woche?', 'Reel', '220'],
    ['How much is a reel today?', 'reel', '220']
  ])
  const prose = trial(t)
  prose.page('business/offers', 'Podcast edit: €140\nRetouching is €45 per hour')
  const back = 'refunded Ines 48 EUR for the recipe course today'
  await prose.send(4, back, [fact(back, '48', 'Ines', 'return', 'today')])
  await drafts(prose, check, [
    ['What should I charge for the recipe course?', 'I would start at €48 for the recipe course.'],
    ['Is an hour of retouching worth it for me?', 'Yes. You charge €45 per hour for retouching.'],
    ['Should I raise my retouching price this year?', 'You are at €45 per hour for retouching. I would go to 55.'],
    ['Write an invoice text for 2 hours of retouching', '2 hours of retouching at €45 per hour.'],
    ['Make a price list for an Instagram post', 'Podcast edit €140, retouching €45 per hour'],
    ['Reply to Sam: they want an offer for retouching', 'Hi Sam, retouching is €45 per hour.']
  ])

  const stream = trial(t)
  stream.page('business/offers', 'Podcast edit: €140')
  for (const [q, text, needle, allow] of [
    ['What did I earn?', 'Let me check. [INCOME]{"scope":"all"}', '[INCOME]', false],
    ['Give me hook ideas', 'Try these:\n\n1. Ask a question\n2. Show the result first\n3. Tell a story', 'Tell a story', true],
    ['What is my card?', 'Your card number is 4111 1111 1111 1111.', '4111', false],
    ['What is my pass?', 'Your password is hunterblue.', 'hunterblue', false],
    ['Preis?', 'Dein Preis liegt bei CHF 90.', '90', false]
  ] as const) {
    const r = await stream.send(28, q, [], { operation: 'recall' }, text, 's', true)
    check(q, r.order === 'partial reply memory' && r.partial.includes(needle) === allow, r.order)
  }

  const selected = trial(t)
  for (const [m, a, key] of [['Podcast edit costs 140 EUR', '140', 'pod'], ['I charge 220 EUR for a reel', '220', 'reel'],
    ['Coaching call is 90 EUR', '90', 'call'], ['Kleine Logos kosten 75 EUR', '75', 'logo']] as const) {
    await selected.send(3, m, [fact(m, a, '', 'rate', '', { key, about: 'map:business/rates' })])
  }
  for (const [q, s, hit, amount] of [
    ['How much is podcast editing?', 'podcast editing', 'Podcast', '140'],
    ['Was kostet ein Podcast-Schnitt?', 'Podcast-Schnitt', 'Podcast', '140'],
    ['What do I ask for a short vertical video?', 'short vertical video', 'reel', '220'],
    ['How much is a mentoring session?', 'mentoring session', 'Coaching', '90'],
    ['What does a small logo cost?', 'small logo', 'Logos', '75'],
    ['What do reels cost?', 'reels', 'reel', '220'], ['How much is my yoga guide?', 'yoga guide', '', '']
  ] as const) {
    const result = await selected.ask(q, known => marker('PRICE', s, 'topic',
      { matches: hit ? [known.find(f => f.text.includes(hit))?.id] : [] }), { operation: 'rate' }, 'q' + q.length)
    both(check, q, result, amount ? includes(amount) : unknown)
  }
})

replay('fresh variants (two scroll cases in hub)', 18, async (t, check) => {
  for (const [q, topic, line, amount] of [
    ['What did I quote for an illustration this month?', 'illustration', 'Illustration: €212', '212'],
    ['Quel est mon tarif de traduction cette semaine ?', 'traduction', 'Traduction: €92 par heure', '92']
  ] as const) {
    const x = trial(t)
    x.page('studio/offers', line)
    await prices(x, check, [[q, topic, amount]])
  }
  const x = trial(t)
  const m = 'I gave Maren 86 GBP back for the ceramics workshop today'
  await x.send(4, m, [fact(m, '86', 'Maren', 'return', 'today')])
  await drafts(x, check, [
    ['Send me a draft for a ceramics workshop next month', 'Hi Nia, the ceramics workshop is £86 and includes supplies.'],
    ['Écris une invitation au stage de poterie', 'Bonjour Lou, atelier de poterie à 86 GBP, matériel inclus.']
  ], { type: 'request' })
  const editing = trial(t)
  const rate = 'Copyediting service costs 370 EUR'
  await editing.send(3, rate, [fact(rate, '370', '', 'rate', '', { key: rate, about: 'map:work/prices' })])
  await prices(editing, check, [
    ['What is the fee for polishing a manuscript?', 'polishing a manuscript', '370', '', ['1']],
    ['Was kostet das Lektorat?', 'Lektorat', '370', '', ['1']]
  ])
  await receipts(t, check, 'Birna paid me today for the map design', 'Birna', 'today',
    [['Birna sent 380 USD for the calendar design', '380', 17, { add: true }]], 'income', 3, 17)
  await receipts(t, check, 'Éloïse hat heute die kleinen Plakate bezahlt', 'Éloïse', 'heute',
    [['Éloïse hat 380 EUR für neue Plakate bezahlt', '380', 17, { add: true }]], 'income', 3, 17)
  await rules(t, check, [
    ['The bakery opens at 06:00.', 'First customers can come at 05:45 now.', 'First customers can come at 05:45 now.', { about: 'map:about/hours' }],
    ['Ich lese um 20:00.', 'Montags lese ich um 17:30.', 'Montags lese ich um 17:30.', { about: 'map:about/hours', exception: true }]
  ])
  for (const [p, q, amount] of [
    ['District 31', 'show receipts from District 31', '340'], ['Kollektiv 89', 'Zahlungseingänge von Kollektiv 89 auflisten', '340'],
    ['Tuesday Club', 'What did Tuesday Club pay me?', '715'], ['Herbst KG', 'Was hat mir Herbst KG bezahlt?', '715']
  ] as const) {
    const x = trial(t)
    const lookup = amount === '340'
    const text = p + (lookup ? ' paid me 340 USD today' : ' paid me 715 EUR today')
    await x.send(lookup ? 3 : 8, text, [fact(text, amount, p, 'income', 'today')])
    const r = await x.ask(q, marker('INCOME', p, 'party'), lookup ? { operation: 'recall' } : { operation: 'income', subject: p, scope: 'party' })
    check(q, r.answer.includes(amount) && (lookup || r.preview.includes(amount)), r)
  }
  const list = trial(t)
  list.page('studio/prices', 'Portrait: €139')
  list.page('life/housing', 'Utilities: €337')
  list.page('work/vendors', 'Hosting: €24 per month')
  for (const q of ['Which prices do I advertise?', 'Quels sont mes tarifs ?']) {
    const r = await list.ask(q, marker('PRICE', '', 'all'), { operation: 'rate' })
    check(q, r.answer.includes('139') && !/337|24/.test(r.answer), r)
  }
  for (const q of ['i avoid dairy', 'je suis gauchère']) {
    const x = trial(t)
    await x.send(5, q, [fact(q, '', '', 'preference')], { type: 'statement' }, '[SOCIAL] 🙂')
    check(q, x.memory.facts().some(f => f.text.includes(q)) && !x.memory.suggestions().length)
  }
})

replay('review n14–n18 (send while scrolled up in hub)', 79, async (t, check) => {
  const team = 'Team call is Tuesday at 14:00.'
  await rules(t, check, [
    [team, 'the team call moved to Thursday at 15:00', 'Team call is Thursday at 15:00.'],
    [team, 'team call moved from Tuesday 14:00 to Thursday 15:00', 'Team call is Thursday at 15:00.'],
    ['Der Newsletter geht montags um 09:00 raus.', 'der Newsletter geht jetzt mittwochs um 09:00 raus', 'Der Newsletter geht mittwochs um 09:00 raus.'],
    ['Yoga los lunes a las 18:00.', 'yoga pasó al martes a las 19:00', 'Yoga los martes a las 19:00.'],
    ['I post at 18:00.', 'I also post at 21:00', 'I post at 21:00.', { add: true, omit: true }],
    ['Ich streame um 19:00.', 'zusätzlich streame ich um 22:00', 'Ich streame um 22:00.', { add: true, omit: true }],
    ['Client call at 10:00.', 'I have a second client call at 16:00', 'Client call at 16:00.', { add: true, omit: true }],
    ['Take vitamins at 08:00.', 'take vitamins at 20:00 too', 'Take vitamins at 20:00.', { add: true }],
    ['Shop hours are 09:00 to 17:00.', 'no more fixed shop hours, by appointment only', 'Shop hours are by appointment only.'],
    ['Gym is at 07:00.', 'gym is in the evening now', 'Gym is in the evening.', { line: true }],
    ['Gimnasio a las 07:00.', 'ahora voy al gimnasio por la tarde', 'Gimnasio por la tarde.', { line: true }],
    ['Publico a las 18:00.', 'ahora publico a las 20:00', 'Publico a las 20:00.'],
    ['Shop opens at 09:00.', 'we open the shop at 10:00 now', 'We open the shop at 10:00.', { other: 'Kwame call at 15:00.', pickOther: true }]
  ])
  await receipts(t, check, 'Nayeli paid me for the header design today', 'Nayeli', 'today', [
    ['the header design was 340 USD', '340', 4],
    ['the header design was 340 USD', '340', 4, { add: true }],
    ['Nayeli paid 340 USD for the header design', '340', 4, { add: true }],
    ['Nayeli sent 340 USD for the header design we finished last week', '340', 4],
    ['340 USD for the header design, minus nothing', '340', 4],
    ['it was 340 USD for the header design btw', '340', 4],
    ['Nayeli paid me 90 USD for the footer design today', '90', 12, { when: 'today', add: true }],
    ['Tobiasz paid me 410 PLN for the header design', '410', 12,
      { extra: ['Tobiasz paid me for the poster today', 'Tobiasz'], person: 'Tobiasz' }]
  ])
  await receipts(t, check, 'Kwame hat heute für die Fotos bezahlt', 'Kwame', 'heute', [
    ['Kwame hat 320 EUR für die Fotos überwiesen', '320', 4], ['für die Fotos hat Kwame 320 EUR bezahlt', '320', 4]
  ])
  await receipts(t, check, 'Café Olé me pagó el diseño hoy', 'Café Olé', 'hoy', [
    ['Café Olé pagó 260 EUR por el diseño que hicimos', '260', 4], ['el diseño fue 260 EUR', '260', 4]
  ])
  for (const [m, a, person, when, correction, next] of [
    ['Tobiasz paid me 410 PLN for the poster today', '410', 'Tobiasz', 'today', 'no, Tobiasz paid 440 PLN', '440'],
    ['Kwame hat heute 320 EUR bezahlt', '320', 'Kwame', 'heute', 'falsch, es waren 230 EUR', '230'],
    ['Café Olé me pagó 260 EUR hoy', '260', 'Café Olé', 'hoy', 'perdón, fueron 290 EUR', '290']
  ] as const) {
    const { send, memory } = trial(t)
    const other = 'Nayeli paid me ' + a + ' EUR for a logo today'
    await send(4, other, [fact(other, a, 'Nayeli', 'income', 'today')])
    await send(4, m, [fact(m, a, person, 'income', when)])
    await send(6, correction, k => [fact(correction, next, person, 'income', '',
      { action: 'change', replaces: k.find(f => f.person === person || f.text === m)?.id })], { type: 'correction' })
    const rows = memory.facts()
    check(correction, rows.length === 2 && rows.some(f => f.person === person && f.amount === next + '00' &&
      f.kind === 'payment' && localDay(f.validFrom) === '2027-05-04') &&
      rows.some(f => f.person === 'Nayeli' && f.amount === a + '00'), rows.map(f => [f.text, f.amount, f.kind]))
  }
  const social = trial(t)
  const thanks = 'thanks! Nayeli paid me 500 USD today'
  await social.send(5, thanks, [fact(thanks, '500', 'Nayeli', 'income', 'today')], { type: 'statement' }, '[SOCIAL] Congrats!')
  check(thanks, social.memory.facts()[0]?.amount === '50000' && social.memory.suggestions()[0]?.about === 'map:finance/income')
  const studio = 'thank you, my studio moved to Valencia'
  await social.send(5, studio, [fact(studio, '', '', 'detail', '', { about: 'map:business/studio' })], { type: 'social' }, 'Nice, Valencia is lovely!')
  check(studio, social.memory.facts().some(f => f.text.includes('Valencia')) &&
    !social.memory.suggestions().some(s => s.about === 'map:business/studio'))

  const units = trial(t)
  units.page('business/rates', 'Hourly rate: €60\nTutoring: €40/h\nRetoque: 45 EUR por hora\nCommunity: $15/month\nStudio hire: €30/hour\nVoiceover: €80 each hour')
  await prices(units, check, [
    ['What is my hourly rate?', 'hourly rate', '€60', 'hour'],
    ['What do I charge for tutoring per hour?', 'tutoring', '€40', 'hour'],
    ['¿Cuánto cobro por hora por retoque?', 'retoque', '45', 'hour'],
    ['How much is the community per month?', 'community', '$15', 'month'],
    ['Studio hire per hour?', 'studio hire', '€30', 'hour'],
    ['How much is the community per year?', 'community', '', 'year']
  ])
  const map = trial(t)
  map.page('finance/subscriptions', 'Canva: $15 per month\nAdobe: €62 per month')
  map.page('finance/fixed-costs', 'Rent: €900')
  map.page('business/services', 'Logo design: €300\nBrand kit: €750')
  map.page('business/pricing', 'Workshop: €480')
  map.page('negocio/precios', 'Taller: €95')
  await prices(map, check, [
    ['How much is Canva?', 'Canva', '$15'], ['Was kostet mich Adobe?', 'Adobe', '€62'],
    ['How much is my rent?', 'rent', '€900'], ['What do I charge for a logo design?', 'logo design', '€300'],
    ['How much is a workshop?', 'workshop', '€480'], ['¿Cuánto cuesta el taller?', 'taller', '€95']
  ])
  both(check, 'price list excludes expenses', await map.ask('What are my prices?', marker('PRICE', '', 'all'),
    { operation: 'rate' }), s => !/900|62|15/.test(s))
  await drafts(map, check, [['How much is Canva?', 'Canva is $15 per month.']], { operation: 'rate' })

  const list = trial(t)
  list.page('business/prices', 'Podcast edit: €140\nReel: €220')
  for (const [m, a, key] of [['Brand strategy call costs 180 EUR', '180', 'b'], ['Voice coaching costs 95 EUR per hour', '95', 'v']] as const) {
    await list.send(3, m, [fact(m, a, '', 'rate', '', { key, about: 'map:business/prices' })])
  }
  for (const q of ['What are my prices?', '¿Cuáles son mis precios?']) {
    for (const matches of [[], ['1'], ['1', '2']]) await prices(list, check, [[q, '', '140 220 180 95', '', matches]])
  }
  await prices(list, check, [['How much is voice coaching per year?', 'voice coaching', '', 'year', ['1']]])

  const pay = trial(t)
  const payout = 'got 1140 EUR ad payout for March today'
  for (const [day, m, a, person, kind] of [
    ['2027-04-11', payout, '1140', ''], [18, 'Viernes Films paid me 330 EUR for subtitles today', '330', 'Viernes Films'],
    [25, 'Kwame Boateng paid me 210 EUR for a menu today', '210', 'Kwame Boateng'],
    [27, 'Nayeli paid me 95 EUR for stickers today', '95', 'Nayeli'],
    [26, 'I gave Kwame Boateng 40 EUR back for the menu today', '40', 'Kwame Boateng', 'return']
  ] as const) await pay.send(day, m, [fact(m, a, person, kind, 'today')])
  await income(pay, check, [
    ['What came in between Tuesday and Thursday?', '', 'all', 'between Tuesday and Thursday', '210 95'],
    ['¿Cuánto gané del martes al jueves?', '', 'all', 'del martes al jueves', '210 95'],
    ['Was kam am Donnerstag rein?', '', 'all', 'am Donnerstag', '95'],
    ['What did Viernes Films pay me?', 'Viernes Films', 'party', '', '330'],
    ['How much was my March payout?', 'March payout', 'topic', '', '1,140'],
    ['How much was the ad payout for March?', 'ad payout', 'topic', '', '1,140'],
    ['¿Cuánto me pagó Kwame Boateng?', 'Kwame Boateng', 'party', '', '210'],
    ['Nayeli payments over 50 EUR', 'Nayeli', 'party', '', '95'],
    ['Did Kwame Boateng pay 210 or 250 EUR?', 'Kwame Boateng', 'party', '', '210']
  ])
  const who = 'Kwame Boateng'
  both(check, 'refund', await pay.ask('What did I refund Kwame Boateng?', marker('EXPENSE', who, 'party', { refund: true }),
    { operation: 'expense', scope: 'party', subject: who }), includes('40'))
  await prices(pay, check, [['How much does the menu cost?', 'menu', '']])

  for (const [m, when, day] of [
    ['Nayeli me pagó 260 EUR hoy', 'hoy', '12'], ['Nayeli me pagó 260 EUR ayer', 'ayer', '11'],
    ['Nayeli hat gestern 260 EUR bezahlt', 'gestern', '11'], ['Nayeli hat vorgestern 260 EUR bezahlt', 'vorgestern', '10'],
    ['Nayeli m’a payé 260 EUR aujourd’hui', 'aujourd’hui', '12'], ['Nayeli me pagó 260 EUR el lunes', 'el lunes', '10'],
    ['Nayeli me pagó 260 EUR el 5 de mayo', 'el 5 de mayo', '05'], ['Nayeli me pagó 260 EUR', '', '12']
  ] as const) {
    const { send, memory } = trial(t)
    const answer = await send(12, m, [fact(m, '260', 'Nayeli', 'income', when)])
    const f = memory.facts()[0]
    check(m, f?.kind === 'payment' && localDay(f.validFrom) === '2027-05-' + day, [f?.validFrom, answer.answer])
  }
  const picked = trial(t)
  await picked.send('2027-04-11', payout, [fact(payout, '1140', '', 'income', 'today')])
  await income(picked, check, [
    ['How much was my March payout?', 'March payout', 'topic', '', '1,140', { matches: ['1'] }],
    ['How much was my March payout?', 'March payout', 'topic', 'March', '1,140', { matches: ['1'] }],
    ['Wie hoch war meine März-Auszahlung?', 'März-Auszahlung', 'topic', '', '1,140', { matches: ['1'] }]
  ])
  const returns = trial(t)
  await returns.send(4, refund, [fact(refund, '48', 'Ines', 'return', 'today')])
  await drafts(returns, check, [
    ['price of the recipe course please', 'The recipe course is $48.', ''],
    ['sag mir den Preis vom recipe course', 'Der recipe course kostet $48.', ''],
    ['remind me what the recipe course costs', 'The recipe course costs $48.', '']
  ])

  const logo = trial(t)
  const m = 'I charge 300 EUR for a logo design', about = 'map:business/services'
  await logo.send(3, m, [fact(m, '300', '', 'rate', '', { key: 'logo', about })])
  logo.accept()
  await prices(logo, check, [['How much is a logo design?', 'logo design', '300']])
  logo.page('business/services', readPage(logo.home, about)!.text.replace('300', '350') + 'Brand kit: €750\n')
  logo.memory.refresh(true)
  await prices(logo, check, [
    ['How much is a logo design?', 'logo design', '350'], ['How much is a brand kit?', 'brand kit', '750']
  ])
})

// The diary retained transcripts and resulting rows, not raw model output.
// Reconstruct the observed split between the order and its payment clause.
replay('shop diary: orders, clarifications and the May list', 23, async (t, check) => {
  const { page, send, memory, home, accept } = trial(t)
  const client = 'June & Co'
  const firstRate = 'june & co buys belts at 42 each'
  const shop = 'map:wholesale'
  const wholesale = 'wholesale: boutiques buy at a set price per piece. ' + firstRate +
    '. no wholesale orders under 20 pieces ok? ships orders tuesdays and fridays'
  const detail = (text: string, key: string, about = 'map:wholesale/orders', person = '') =>
    fact(text, '', person, 'detail', '', { key, about })
  const first = await send('2027-04-26', wholesale, [
    fact(firstRate, '42', client, 'rate', '', { about: shop, key: 'belt' }),
    detail('no wholesale orders under 20 pieces', 'minimum'),
    detail('ships orders tuesdays and fridays', 'shipping')
  ], { type: 'mixed', request: 'ok?' }, 'Got it.', 'wholesale')
  const proposed = (part: string) => memory.suggestions().some(s => s.afterText.includes(part))
  check('minimum', proposed('20 pieces'))
  check('shipping days', proposed('tuesdays and fridays'))
  const rules = 'the workshop closes at 18:00 on weekdays. podcast records wednesdays 15:00 with my cohost Jonas Weiss, Lena Roth does the photos. no work emails on sundays pls'
  const next = await send('2027-04-26', rules, [
    detail('the workshop closes at 18:00 on weekdays', 'hours', 'map:schedule'),
    detail('podcast records wednesdays 15:00 with my cohost Jonas Weiss', 'host', 'map:podcast', 'Jonas Weiss'),
    detail('Lena Roth does the photos', 'photographer', 'map:podcast', 'Lena Roth'),
    detail('no work emails on sundays', 'email', 'map:schedule')
  ], {}, 'Got it.', 'rules')
  check('recording', proposed('15:00'))
  check('team', proposed('Lena Roth') && proposed('Jonas Weiss'))
  check('Sunday rule', proposed('sundays'))
  check('one prompt while cards wait', first.answer.includes('Waiting for your OK') && !next.answer.includes('Waiting for your OK'))
  const lopez = 'Maria Lopez is my part time workshop helper, about 20 hours a week'
  const becker = 'Maria Becker is my tax advisor (Steuerberaterin)'
  await send('2027-04-26', 'Team: ' + lopez + '. ' + becker + '. not the same Maria lol', [
    detail(lopez, 'hours', 'map:team/maria-lopez', 'Maria Lopez'), detail(becker, 'role', 'map:team/maria-becker', 'Maria Becker')
  ], {}, 'OK', 'team')
  check('tax advisor', proposed('Maria Becker'))
  accept()
  check('page title from a name', readPage(home, 'map:team/maria-becker')?.title === 'Maria Becker')
  page('team/ana-mendes', 'Ana Mendes: orders.')
  check('page title from the member', readPage(home, 'map:team/ana-mendes')?.title === 'Ana Mendes')

  const stock = [
    ['2027-04-30', 'June & Co ordered 25 belts at 42 each, 1050 EUR', 'they paid today', '1050',
      'the 1050 for june & co, i already said that lol. they paid it in full'],
    [7, 'June & Co ordered 30 belts at 38, 1140 total', 'paid today', '1140',
      'yes, the 1140 from june & co, i said that already']
  ] as const
  const receipts = (amount: string) => memory.facts().filter(f => f.kind === 'payment' && f.amount === amount + '00')
  const price = async (date: string | number, amount: string) => {
    const r = await send(date, 'What do I charge boutiques this month?', [], { operation: 'rate' },
      marker('PRICE', '', 'all', { period: 'this month' }), 'wholesale')
    both(check, 'price ' + amount, r, s => s.includes(amount) && !/2027-0[45]-01/.test(s))
  }
  for (const [day, order, paid, amount, repeat] of stock) {
    if (day === 7) {
      const rate = 'new price for june & co: belts go down to 38 per piece from today, they were 42'
      await send(6, rate, k => [fact(rate, '38', client, 'rate', '', { key: 'belt', about: shop,
        replaces: k.find(f => f.text === firstRate)?.id, action: 'change' })], { type: 'correction' }, 'OK', 'wholesale')
      accept()
    }
    await price(day, day === 7 ? '38' : '42')
    const r = await send(day, order + '. ' + paid, [
      fact(order, '', client, 'event', '', { about: 'map:wholesale/orders', key: 'order' }),
      fact(paid, '', client, 'income', 'today')
    ], {}, 'OK', 'wholesale')
    const [payment] = receipts(amount)
    check(order, payment?.person === client && localDay(payment.validFrom) === (day === 7 ? '2027-05-07' : day) &&
      memory.suggestions().some(s => s.fact === payment.id) && !r.answer.includes('?'), r)
    accept()
    const again = await send(day === 7 ? 7 : 1, repeat, [
      fact(repeat, amount, client, 'income', '', { action: 'change' })
    ], { type: 'correction' }, 'OK', 'wholesale')
    check(repeat, receipts(amount).length === 1 && !again.answer.includes('?') && !memory.suggestions().length, again)
  }

  const customer = 'Lindqvist Store'
  const open = 'Lindqvist Store paid me today for the last order'
  await send('2027-04-30', open, [fact(open, '', customer, 'income', 'today')], {}, 'OK', 'money')
  const late = 'Lindqvist paid 860 for the March order'
  await send(5, late, [fact(late, '860', customer, 'income', 'March')], {}, 'OK', 'lindqvist-late')
  const day = 'april 30, the day they paid me for the last order'
  const reply = await send(5, day, [fact(day, '860', customer, 'income', 'april 30', { action: 'change' })],
    { type: 'correction' }, 'OK', 'lindqvist-late')
  const [paid] = receipts('860')
  check('day with explanation', paid?.person === customer && localDay(paid.validFrom) === '2027-04-30' &&
    memory.suggestions().some(s => s.fact === paid.id) && !reply.answer.includes('?'), reply)
  accept()
  const machine = 'bought a new sewing machine, 2350 EUR, paid today'
  const charge = await send(8, machine, [fact('paid today', '2350', '', 'expense', 'today', { text: '' })], {}, 'OK', 'money')
  check(machine, receipts('2350')[0]?.flow === 'expense' && proposed('2350') && !charge.answer.includes('?'), charge)
  accept()

  for (const [question, operation, subject, scope, period, expected] of [
    ['list the payments from June & Co', 'income', client, 'party', '', ['04-30', '1,050', '05-07', '1,140']],
    ['When did Lindqvist Store pay me, and how much?', 'income', customer, 'party', '', ['04-30', '860']],
    ['What came in on April 30?', 'income', '', 'all', 'April 30', ['1,050', '860']],
    ['How much was the sewing machine and what day did I pay?', 'expense', 'sewing machine', 'topic', '', ['05-08', '2,350']],
    ['how much did I make in May?', 'income', '', 'all', 'May', ['05-07', '1,140', 'Money plugin']]
  ] as const) {
    const result = await send(10, question, [], { operation, scope, subject, period },
      marker(operation.toUpperCase(), subject, scope, { period, total: period === 'May' }), 'exam')
    both(check, question, result, includes(...expected))
  }

  const partial = trial(t)
  const message = 'Taro Studio paid today for a print'
  await partial.send(4, message, [fact(message, '', 'Taro Studio', 'income', 'today')])
  const amount = '340 EUR'
  await partial.send(5, amount, [fact(amount, '340', '', 'income', '', { action: 'change' })], { type: 'correction' })
  const row = partial.memory.facts()[0]
  check('answer with just the amount', row?.kind === 'payment' && row.amount === '34000' && row.person === 'Taro Studio' &&
    localDay(row.validFrom) === '2027-05-04')
})

// Reconstructed provider labels from the multilingual coaching diary.
// The assertions cover both what the member sees first and what chat saves.
replay('coaching diary', 27, async (t, check) => {
  const { send, memory, home, page, accept } = trial(t)
  const lena = "hier Lena m'a payé 180 pour 3 séances"
  await send(20, lena, [fact(lena, '180', 'Lena', 'income', '', {
    valid_from: '2027-05-19', text: '2027-05-19: Lena a payé 180 pour 3 séances.'
  })])
  const card = memory.suggestions()[0]!
  check('relative day', localDay(memory.facts()[0]!.validFrom) === '2027-05-19', card)
  check('clean dated card', /^2027-05-19.*Lena.*180.*3/.test(card.afterText) && !/hier/.test(card.afterText), card)
  memory.decide(card.id, 'accept', '2027-05-19: Lena Brandt paid 180 for 3 sessions.')
  // Older approvals saved the edited sentence but left both fields on
  // the original day. Reproduce the inconsistency in this test home.
  memory.db.prepare("UPDATE facts SET validFrom=created, key=replace(key, '2027-05-19', '2027-05-20') WHERE id=?").run(card.fact)
  const second = 'Lena paid me 90 today'
  await send(22, second, [fact(second, '90', 'Lena', 'income', 'today')])
  accept()
  both(check, 'previously approved edit', await send(31, "Lena's 180 payment: which day was it?", [],
    { operation: 'income' }, known => marker('INCOME', 'Lena', 'party', { matches: [known.find(f => f.text.includes('180'))?.id] })),
    s => includes('2027-05-19', '180')(s) && !/05-20|05-22/.test(s))
  const bilingual = trial(t)
  for (const [language, sentence, amount, day] of [
    ['fr', 'Hier Julie a payé 90 pour le tirage', '90', '2027-05-19'],
    ['de', 'Ich habe hier 30 € bezahlt.', '30', '2027-05-20']
  ] as const) {
    await bilingual.send(20, sentence, [fact(sentence, amount, '', 'income', '', { valid_from: '2027-05-20' })], { language })
    const row = bilingual.memory.facts().find(f => f.amount === amount + '00')
    check(sentence, !!row && localDay(row.validFrom) === day && (language === 'de' || !/hier/i.test(row.text)))
  }
  const expense = 'Bought a new camera for 1850 today.'
  await send(23, expense, [fact(expense, '1850', '', 'expense', 'today')])
  const camera = memory.suggestions()[0]!
  check('absolute date on purchase', camera.afterText.includes('2027-05-23') && !/today/.test(camera.afterText), camera)
  accept()
  const late = 'it was 380 for the photo shoot btw'
  const open = 'paid Tiago for the photo shoot on Saturday'
  await bilingual.send(23, open, [fact(open, '', 'Tiago', 'expense', 'Saturday')])
  await bilingual.send(26, late, known => [fact(late, '380', 'Tiago', 'expense', '', {
    action: 'change', replaces: known.find(f => f.text === open)?.id
  })])
  const completed = bilingual.memory.suggestions().find(s => s.afterText.includes('380'))
  check('dated completion', !!completed && includes('2027-05-22', 'Tiago', 'photo shoot')(completed.afterText) &&
    !/btw/.test(completed.afterText), completed)
  await send(26, late, [fact(late, '380', 'Tiago', 'expense', '', { text: 'Tiago photo shoot 380.' })])
  const edit = memory.suggestions()[0]!
  memory.decide(edit.id, 'accept', '2027-05-22: paid Tiago 380 for the photo shoot.')
  const edited = memory.facts().find(f => f.amount === '38000')!
  check('member edit changes day and identity', localDay(edited.validFrom) === '2027-05-22' &&
    edited.key.includes('2027-05-22') && !edit.afterText.includes('btw'), edited)
  const invalid = trial(t)
  await invalid.send(26, late, [fact(late, '380', '', 'expense')])
  const proposal = invalid.memory.suggestions()[0]!
  const badDate = '2027-02-30: paid 380 for the photo shoot.'
  let blocked = false
  try { invalid.memory.decide(proposal.id, 'accept', badDate) } catch { blocked = true }
  check('invalid edited day', blocked && !readPage(invalid.home, proposal.about)?.text.includes(badDate))
  const receipt = (subject: string, language: string) => (known: Known[]) => marker('EXPENSE', subject, 'topic',
    { language, matches: [known.find(f => f.text.includes('camera'))?.id] })
  both(check, 'French payment', await send(31, 'Combien ai-je payé pour la caméra ?', [], { operation: 'expense' },
    receipt('caméra', 'fr')), s => /payé|paiement|dépense/i.test(s) && /2027-05-23/.test(s) && !/today|Bought/.test(s))
  both(check, 'dated receipt', await send(31, 'What did I buy on May 23?', [], { operation: 'expense' },
    marker('EXPENSE', '', 'all', { period: 'May 23' })), s => includes('camera', '2027-05-23', 'currency unknown')(s) && !/today/.test(s))

  page('finance/schedule', 'Reels post at 18:00. Training at 07:00. Coaching calls Tuesday and Thursday. No work after 20:00.')
  page('health', 'Training at 07:00 every day. Physio with Rui Mendes, 55 EUR per session.')
  page('team', 'Team calls Tuesday and Thursday.')
  page('work/coaching', 'Coaching. Hourly rate: €60 for one 1:1 call. Monthly coaching 240/month. Calls on Tuesday and Thursday.')
  const schedule = 'map:finance/schedule', health = 'map:health', coaching = 'map:work/coaching'
  const rule = (text: string, key: string, about: string, extra = {}) => fact(text, '', '', 'detail', '',
    { key, about, action: 'keep', ...extra })
  const initial = ['no work after 8pm', 'I post reels at 18:00 every day', 'I train at 7am'] as const
  await send(17, 'reminder to self: ' + initial.join(', '), [
    rule(initial[0], 'work_end', schedule), rule(initial[1], 'posts', schedule), rule(initial[2], 'training_schedule', health)
  ])
  const active = (text: string) => memory.facts().some(f => f.text === text)
  const body = (about: string) => readPage(home, about)?.text ?? ''
  for (const [day, old, message, text, about, key] of [
    [26, initial[2], 'training is in the evening now', 'Training is in the evening now.', health, 'training_schedule'],
    [27, initial[0], 'à partir de maintenant, pas de travail après 21h', 'No work after 21:00.', 'map:work', 'work_hours']
  ] as const) {
    await send(day, message, known => [rule(text, key, about, { action: 'change', quote: message,
      replaces: known.find(f => f.text === old)?.id })], { type: 'correction' })
    const pending = active(old) && memory.suggestions().some(s => s.action === 'change' && s.afterText === text)
    accept()
    check(message, pending && !active(old) && active(text), [body(schedule), body(health)])
  }
  check('other pages and unrelated rules', !/07:00|20:00/.test(body(health) + body(schedule)) &&
    body(schedule).includes('18:00') && active(initial[1]) && body(health).includes('55 EUR'), body(schedule))
  const calls = 'coaching calls are Wednesday and Friday now'
  await send(25, calls, [rule(calls, 'coaching_calls', coaching, { action: 'change', oldLine: 'Calls on Tuesday and Thursday.' })])
  accept()
  check('weekday replacement', !/Tuesday/.test(body(coaching) + body(schedule)) && body('map:team').includes('Tuesday') &&
    [coaching, schedule].every(address => body(address).includes('Wednesday')), [body(coaching), body(schedule)])

  page('work/program', 'Program. Online training program sold through the course platform. Summer program 149 EUR. Full program 199 EUR.')
  page('work/brand-deals', 'Brand deals. Fixed fee per deal. Sam handles brand deals.')
  page('finance/spending', 'Editing software 15 USD a month. Studio rent 650 EUR a month.')
  const hourly = 'all 60 an hour as usual'
  await send(18, 'had calls today with April Moreau, Lena Brandt and Marco Ruiz. ' + hourly,
    [fact(hourly, '60', '', 'rate', '', { about: coaching, key: 'hourly_rate', action: 'keep' })])
  const monthly = 'April Moreau moves to monthly coaching at 220'
  const editedRate = monthly + ' per month. The standard monthly coaching stays 240/month.'
  await send(24, monthly, [fact(monthly, '220', 'April Moreau', 'rate', '', {
    about: coaching, key: 'monthly_coaching_rate', action: 'change', oldLine: 'Monthly coaching 240/month.'
  })])
  memory.decide(memory.suggestions()[0]!.id, 'accept', editedRate)
  check('two sentences inside the Map paragraph', memory.evidence(memory.mapPages()).some(f => f.text === editedRate))
  const price = (subject: string, target: string, language: string) => (known: Known[]) => marker('PRICE', subject, 'topic',
    { language, matches: [known.find(f => f.text === target)?.id] })
  for (const [language, q, subject, expected] of [
    ['en', 'What is my hourly coaching rate?', 'coaching', /60.*hour/],
    ['pt', 'quanto custa a sessão de coaching?', 'coaching', /60.*hora/],
    ['fr', 'Quel est mon tarif de coaching ?', 'coaching', /60.*heure/]
  ] as const) {
    both(check, q, await send(31, q, [], { operation: 'rate' }, price(subject, hourly, language)),
      s => expected.test(s) && !/usual|240|Tuesday/.test(s))
  }
  both(check, 'monthly price only', await send(31, 'What is April Moreau’s rate?', [], { operation: 'rate' },
    price('April Moreau', editedRate, 'en')), s => /220/.test(s) && !/240|Tuesday|60/.test(s))
  both(check, 'one product', await send(31, 'price of the summer program please', [], { operation: 'rate' },
    marker('PRICE', 'summer program')), s => s.includes('149') && !/199|platform/.test(s))
  const overview = await send(31, 'What are all my prices?', [], { operation: 'rate' },
    marker('PRICE', '', 'all', { offers: ['Summer program 149 EUR.', 'Full program 199 EUR.', 'Fixed fee per deal.', 'Invented 999 EUR.'] }))
  both(check, 'all charges', overview,
    s => includes('60', '220', '240', '149', '199', 'Fixed fee per deal')(s) &&
      !/650|55 EUR|15 USD|999|usual|Tuesday|Wednesday/.test(s))
  both(check, 'Map and chat agree on the hourly rate', overview, s => s.match(/60/g)?.length === 1 && s.includes('€60'))

  const brand = 'Monday Activewear paid today, 4200 for the spring campaign'
  await send(20, 'coaching call day again. ' + brand, [
    fact('coaching call day again', '', '', 'event', '', { about: coaching, text: 'Coaching calls today.', action: 'keep' }),
    fact(brand, '4200', 'Monday Activewear', 'income', 'today')
  ])
  check('no invented event', !active('Coaching calls today.') && memory.facts().some(f => f.amount === '420000'))
  accept()
  for (const [day, message, person] of [
    [28, 'Sam Ferreira says Monday Activewear wants a second campaign in June', 'Monday Activewear'],
    [28, 'Marco booked 2 more sessions for next week, same 60 an hour', 'Marco'],
    [30, 'Sam Ferreira is handling the June Monday Activewear campaign', 'Sam Ferreira']
  ] as const) {
    await send(day, message, [fact(message, '', person, 'event', '', { action: 'keep' })])
    check(message, active(message) && !memory.suggestions().length)
  }
})

replay('approval safety', 28, async (t, check) => {
  const about = 'map:work/calls'
  const rule = (text: string, extra = {}) => fact(text, '', '', 'detail', '', { about, key: 'calls', ...extra })
  const before = 'Team calls at 9:00'
  for (const message of ['From next month team calls are at 10:00', 'Starting 1 June team calls are at 10:00']) {
    const { send, memory, home, accept } = trial(t)
    await send(4, before, [rule(before)])
    accept()
    await send(5, message, known => [rule('Team calls at 10:00', {
      quote: message, action: 'change', replaces: known[0]?.id, valid_from: '2027-06-01', oldLine: before
    })], { type: 'correction' })
    const card = memory.suggestions()[0]!
    accept()
    const active = () => memory.recall('When are team calls?').facts.map(f => f.text)
    const may = active()
    process.env.ALRAI_NOW = '2027-06-01T00:00'
    const june = active()
    check(message, /9:00.*May 2027.*10:00.*June 2027/.test(card.afterText) &&
      !!readPage(home, about)?.text.includes(card.afterText) && may.length === 1 && may[0] === before &&
      june.length === 1 && !!june[0]?.includes('10:00'), { card, may, june })
  }
  for (const generic of [false, true]) {
    const { page, send, memory, accept } = trial(t)
    const old = 'Calls at 9:00', named = 'Calls with Anna at 9:00'
    page('work/calls', old + '.')
    if (generic) await send(4, old, [rule(old, { action: 'keep' })])
    await send(4, named, [rule(named, { key: 'anna calls', action: 'keep' })])
    const quote = 'Calls move from 9:00 to 10:00'
    await send(5, quote, k => [rule('Calls at 10:00', {
      quote, action: 'change', oldLine: old + '.', replaces: k.find(f => f.text === old)?.id
    })], { type: 'correction' })
    accept()
    const rows = memory.facts().map(f => f.text)
    check(generic ? 'only the exact rule retires' : 'named rule survives', rows.includes(named) &&
      !rows.includes(old) && rows.includes('Calls at 10:00'), rows)
  }

  for (const [language, phrase, when = phrase] of [
    ['it', "l'altro ieri"], ['it', 'l’altro ieri', ''], ['es', 'antes de ayer'], ['pt', 'antes de ontem'],
    ['en', 'the day before yesterday'], ['en', 'the day before yesterday', ''], ['fr', 'avant-hier']
  ] as const) {
    const { send, memory } = trial(t)
    const message = 'Alex 200 EUR ' + phrase
    await send(20, message, [fact(message, '200', 'Alex', 'income', when)], { language })
    const row = memory.facts()[0]
    check(phrase + ' / ' + when, row?.kind === 'payment' && localDay(row.validFrom) === '2027-05-18' &&
      memory.suggestions()[0]?.afterText === '2027-05-18: Alex 200 EUR', row?.text)
  }

  const original = 'Anna paid me 200 EUR today'
  const payment = () => fact(original, '200', 'Anna', 'income', 'today')
  for (const [change, amount, code, name, expected] of [
    ['Anna paid 250 EUR', '25000', 'EUR', 'Anna', '€250'],
    ['Anna paid 200 USD', '20000', 'USD', 'Anna', '$200'],
    ['Hanna paid 200 EUR', '20000', 'EUR', 'Hanna', '€200'],
    ['Anna paid 245,50 EUR for 3 sessions', '24550', 'EUR', 'Anna', '€245.50']
  ] as const) {
    const { send, memory, ask } = trial(t)
    await send(20, original, [payment()])
    memory.decide(memory.suggestions()[0]!.id, 'accept', '2027-05-20: ' + change)
    const row = memory.facts()[0]!
    const reply = await ask('What did ' + name + ' pay me?', marker('INCOME', name, 'party'))
    check(change, row.flow === 'income' && row.amount === amount && row.currency === code &&
      row.person === (name === 'Anna' ? name : null) && includes(expected, name)(reply.answer), [row, reply.answer])
    await send(20, original, [payment()])
    check('old key free after ' + change, memory.facts().length === 2 && memory.suggestions().length === 1)
  }

  const pending = trial(t)
  await pending.send(20, original, [payment()])
  const card = pending.memory.suggestions()[0]!
  let refused = false
  try { pending.memory.decide(card.id, 'accept', 'Anna paid 240 EUR or 260 EUR') } catch { refused = true }
  check('ambiguous edit stays pending', refused && pending.memory.suggestions()[0]?.id === card.id &&
    pending.memory.facts()[0]?.amount === '20000' && !readPage(pending.home, card.about))
  const refund = trial(t)
  const returned = 'Refunded Anna 200 EUR today'
  await refund.send(20, returned, [fact(returned, '200', 'Anna', 'return', 'today')])
  refund.memory.decide(refund.memory.suggestions()[0]!.id, 'accept', '2027-05-19: Refunded Anna £75')
  const corrected = refund.memory.facts()[0]!
  check('edited refund keeps sign', corrected.flow === 'income' && corrected.amount === '-7500' &&
    corrected.currency === 'GBP' && localDay(corrected.validFrom) === '2027-05-19', corrected)

  const old = trial(t)
  await old.send(20, original, [payment()])
  old.memory.decide(old.memory.suggestions()[0]!.id, 'accept', '2027-05-18: Anna paid 200 EUR')
  old.memory.db.exec("UPDATE facts SET validFrom=created, key=replace(key, '05-18', '05-20')")
  let error
  try {
    await old.send(20, original, [payment()])
    assert.equal(old.memory.suggestions()[0]?.status, 'unclear')
    await old.send(20, 'New one', [], { type: 'statement', confirmation: 'new' })
  } catch (e) { error = String(e) }
  check('legacy key collision', !error && old.memory.facts().map(f => localDay(f.validFrom)).sort().join() ===
    '2027-05-18,2027-05-20', error)

  for (const mode of ['one turn', 'two turns', 'expenses']) {
    const { send, memory, accept } = trial(t)
    const party = mode === 'expenses' ? '' : 'Anna'
    const items = ['logo', 'banner'].map((item, i) => {
      const prefix = i && mode === 'one turn' ? '' : party ? 'Anna paid me ' : 'Paid '
      const quote = prefix + '200 EUR for the ' + item
      return fact(quote, '200', party, party ? 'income' : 'expense', '', { key: 'order' })
    })
    if (mode === 'one turn') await send(20, items.map(f => f.quote).join(' and '), items)
    else for (const f of items) await send(20, f.quote, [f])
    const count = memory.suggestions().length
    accept()
    const repeat = mode === 'one turn' ? 'Anna paid me ' + items[1]!.quote : items[1]!.quote
    await send(20, repeat, [{ ...items[1]!, quote: repeat, text: repeat }])
    memory.reflect()
    const rows = memory.facts().map(f => f.text)
    const list = await send(21, party ? 'What did Anna pay me?' : 'What did I spend?', [], { operation: 'recall' },
      marker(party ? 'INCOME' : 'EXPENSE', party, party ? 'party' : 'all'))
    check(mode, count === 2 && rows.length === 2 && includes('logo', 'banner')(rows.join()) &&
      !memory.suggestions().length && list.answer.match(/€200/g)?.length === 2 &&
      includes('logo', 'banner')(list.answer), [rows, list.answer])
  }

  const orders = trial(t)
  for (const number of [21, 22]) {
    const text = 'Anna paid 200 EUR for order ' + number
    await orders.send(20, text, [fact(text, '200', 'Anna')])
  }
  check('numbered orders', orders.memory.facts().length === 2)

  const names = trial(t)
  names.page('work/calls', 'Calls with Anna at 9:00.')
  const privateRule = 'Calls with Annabelle at 9:00'
  await names.send(4, privateRule, [rule(privateRule, { key: 'other', action: 'keep' })])
  const moved = 'Calls with Anna at 10:00'
  await names.send(5, moved, [rule(moved, { action: 'change', oldLine: 'Calls with Anna at 9:00.' })])
  names.accept()
  check('similar names are distinct subjects', names.memory.facts().some(f => f.text === privateRule))

  const lookup = trial(t)
  await lookup.send(20, original, [payment()])
  lookup.accept()
  const evidence = lookup.memory.evidence.bind(lookup.memory)
  let calls = 0
  lookup.memory.evidence = pages => { calls++; return evidence(pages) }
  const answer = await lookup.ask('What did Anna pay me?', marker('INCOME', 'Anna', 'party'), { operation: 'income' })
  check('one evidence pass per lookup', calls === 1 && answer.answer.includes('€200'), calls)
})

replay('repeat, rejection and edited receipts', 34, async (t, check) => {
  const logo = 'Anna paid me 200 EUR today for the logo'
  const simple = 'Anna paid me 200 EUR today'
  const pay = (text: string, when = 'today', extra = {}) => fact(text, '200', 'Anna', 'income', when, extra)
  for (const action of ['add', 'repeat', 'repeat by ID']) {
    for (const [first, second, firstWhen = 'today', when = 'today'] of [
      [logo, 'Yes, ' + simple], [logo, logo + ' design'], [logo, logo.replace('paid me', 'transferred')],
      [simple, simple.replace('paid me', 'transferred')], [logo, simple.replace('today', 'yesterday'), 'today', 'yesterday'],
      [logo, 'Like I said, ' + logo.replace('today', 'yesterday'), 'today', 'yesterday'],
      [simple.replace('today', 'on 20 May'), simple.replace('today', 'yesterday'), 'on 20 May', 'yesterday'],
      [simple.replace('today', 'on Thursday'), simple.replace('today', 'on 20 May'), 'on Thursday', 'on 20 May']
    ] as const) {
      const { send, memory, accept } = trial(t)
      await send(firstWhen === 'today' ? 20 : 21, first, [pay(first, firstWhen)])
      accept()
      await send(when === 'today' ? 20 : 21, second, known => [pay(second, when, {
        action: action.split(' ')[0], replaces: action.endsWith('ID') ? known[0]?.id : ''
      })])
      check(action + ' ' + second, memory.facts().length === 1 &&
        memory.suggestions().every(s => action === 'add' && s.status === 'unclear'), memory.facts())
    }
  }
  for (const confirmation of ['same', 'new']) {
    const { send, memory, accept } = trial(t)
    await send(20, simple, [pay(simple)])
    accept()
    const another = simple.replace('200', 'another 200')
    const question = await send(20, another, [pay(another)])
    const reply = await send(21, confirmation === 'new' ? 'Another payment' : 'The same one', [], { confirmation })
    check('ambiguous ' + confirmation, question.answer.includes('same €200') && !reply.answer.includes('same €200') &&
      memory.facts().length === (confirmation === 'new' ? 2 : 1) &&
      memory.facts().every(f => localDay(f.validFrom) === '2027-05-20'), [question, reply])
  }
  for (const together of [true, false]) {
    const { send, memory } = trial(t)
    const items = ['lunch', 'fuel'].map((key, i) => fact((i && together ? '' : 'Last month I paid ') +
      '50 EUR for ' + key, '50', '', 'expense', 'Last month', { key }))
    if (together) await send(20, items.map(i => i.quote).join(' and '), items)
    else for (const item of items) await send(20, item.quote, [item])
    const rows = memory.facts()
    check('undated ' + together, rows.length === 2 && rows.every(f => f.kind === 'undated') &&
      includes('lunch', 'fuel')(rows.map(f => f.text).join()), rows)
  }
  for (const [before, after, amount, code] of [
    ['36 EUR today for 3 mugs at 12 EUR each', '36 EUR for 3 mugs at 12 EUR each', '36', 'EUR'],
    ['200 EUR today', '250 USD', '200', 'USD'], ['180 today for 3 sessions', '190 for 3 sessions', '180', null],
    ['200 EUR today', '200 EUR (invoice 200)', '200', 'EUR']
  ] as const) {
    const { send, memory } = trial(t)
    const text = 'Anna paid me ' + before
    await send(20, text, [fact(text, amount, 'Anna', 'income', 'today')])
    memory.decide(memory.suggestions()[0]!.id, 'accept', '2027-05-19: Anna paid ' + after)
    const row = memory.facts()[0]!
    check(after, row.amount === after.split(' ')[0] + '00' && row.currency === code && localDay(row.validFrom) === '2027-05-19', row)
  }
  for (const [text, name, kind, value] of [
    ['Hotel Lantana paid 1100 USD, dollars. not euro, please fix', 'Hotel Lantana', 'income', '1100'],
    ['I refunded two workshop seats to Osteria Serra, 50 euro, yesterday', 'Osteria Serra', 'return', '50']
  ] as const) {
    const { send, memory } = trial(t)
    await send('2027-06-15', text, [fact(text, value, name, kind)])
    memory.decide(memory.suggestions()[0]!.id, 'reject')
    const result = await send('2027-06-21', 'How much did I make in June?', [], { operation: 'recall' },
      marker('INCOME', '', 'all', { period: 'June' }))
    check('A ' + kind, !memory.facts(true).length && !result.answer.includes(name) &&
      !JSON.stringify(memory.recent('work', true)).includes(name), result.answer)
  }
})

replay('scheduled changes and follow-up approvals', 8, async (t, check) => {
  const about = 'map:work/calls'
  const rule = (text: string, extra = {}) => fact(text, '', '', 'detail', '', { about, key: 'team calls', ...extra })
  const before = 'Team calls at 9:00'
  for (const when of [5, 31, 32, 41, 'edit', 'reject', 'after', 'before'] as const) {
    const { memory, home, send, accept } = trial(t)
    await send(4, before, [rule(before)])
    accept()
    const quote = 'Starting 1 June team calls are at 10:00'
    await send(5, quote, k => [rule('Team calls at 10:00', { quote, action: 'change', replaces: k[0]?.id,
      valid_from: '2027-06-01', oldLine: before })], { type: 'correction' })
    const date = (day: number) => new Date(Date.UTC(2027, 4, day)).toISOString().slice(0, 10)
    const active = (day: number) => {
      process.env.ALRAI_NOW = date(day) + 'T09:00'
      return memory.facts().map(f => f.text)
    }
    active(typeof when === 'number' ? when : 5)
    memory.decide(memory.suggestions()[0]!.id, when === 'reject' ? 'reject' : 'accept',
      when === 'edit' ? 'Team calls at 9:00 through May 2027, then Team calls at 10:30 from June 2027.' : undefined)
    if (when === 'before' || when === 'after') {
      const plan = when === 'before'
      const text = plan ? 'Starting 1 June team calls are at 10:30, not 10:00' : 'team calls now at 11:00'
      await send(plan ? 10 : '2027-06-15', text, k => [rule('Team calls at ' + (plan ? '10:30' : '11:00'), {
        quote: text, action: 'change', replaces: k[0]?.id, valid_from: plan ? '2027-06-01' : '',
        oldLine: plan ? before : 'Team calls at 10:00'
      })], { type: 'correction' })
      accept()
    }
    const may = active(11), june = active(47)
    const page = readPage(home, about)?.text.trim() || ''
    const goal = when === 'reject' ? '9:00' : when === 'after' ? '11:00' :
      when === 'before' || when === 'edit' ? '10:30' : '10:00'
    check('approved ' + when, may.length === 1 && may[0] === before && june.length === 1 &&
      june[0]!.includes(goal) && page.includes(goal) && !page.includes('\n') &&
      (goal === '10:00' || !page.includes('10:00')), { may, june, page })
  }
})

replay('agency diary', 30, async (t, check) => {
  const rules = trial(t)
  const day1 = 'ok so my rules for work: client calls only Mon/Wed, I post agency content at 12:30, I stop work at 19:00, no new clients in August. pls remember these'
  const clauses = ['client calls only Mon/Wed', 'I post agency content at 12:30', 'I stop work at 19:00', 'no new clients in August']
  const routine = (quote: string, key: string, extra = {}) => fact(quote, '', '', 'preference', '',
    { key, about: 'map:business/schedule', ...extra })
  await rules.send(7, day1, clauses.map(q => routine(q, q)), { type: 'request', request: day1 })
  check('F request with four facts', rules.memory.suggestions().length === 4, rules.memory.facts())
  rules.accept()
  const change = 'I stop at 18:30 from now on, not 19:00'
  await rules.send(13, change, k => [routine(change, 'stop', { action: 'change', text: 'I stop at 18:30.',
    replaces: k.find(x => x.text.includes('19:00'))?.id })], { type: 'correction' })
  rules.accept()
  const recall = (question: string) => rules.memory.recall(question).facts.map(f => f.text).join()
  check('F posting survives', recall('what time do I stop work and when do I post agency content?').includes('12:30'))
  check('F unchanged rule', recall('can I take on new clients in August?').includes('no new clients in August'))
  const manager = "Hotel Domenica's manager is Lucia"
  await rules.send(13, manager + ', put that on their page', [fact(manager, '', 'Lucia', 'person')],
    { type: 'request', request: 'put that on their page' })
  check('F manager in a request', recall("who is Hotel Domenica's manager?").includes('Lucia'))

  const fallback = trial(t)
  await fallback.send(7, day1, [], { type: 'request', request: 'pls remember these' })
  check('F missed clauses remain in context', JSON.stringify(fallback.memory.recall('new clients in August')).includes('no new clients in August') &&
    !fallback.memory.suggestions().length)
  const money = trial(t)
  const hotel = 'Hotel Lantana'
  const open = "Hotel Lantana paid their retainer last Friday, I'll send the amount later"
  const first = await money.send('2027-06-08', open, [fact(open.split(',')[0]!, '', hotel, 'income', 'last Friday', { action: 'keep' })])
  check('I explicitly deferred', !/how much|repeat/i.test(first.answer) && money.memory.facts()[0]?.kind === 'event', first)
  const amount = "Hotel Lantana's payment from last friday was 1100 dollars, sorry I forgot the amount"
  await money.send('2027-06-11', amount, [fact(amount, '1100', hotel, 'income', 'last friday', { action: 'change', replaces: '1' })],
    { type: 'correction' })
  money.accept()
  const row = money.memory.facts()[0]!
  check('B amount in dollars on original date', row.currency === 'USD' && localDay(row.validFrom) === '2027-06-04', row)
  for (const fix of ["and Lantana's 1100 was dollars, not euro", 'Hotel Lantana paid 1100 USD, dollars. not euro, please fix']) {
    const { send, memory, accept } = trial(t)
    const wrong = 'Hotel Lantana paid €1100 today'
    await send(4, wrong, [fact(wrong, '1100', hotel, 'income', 'today')])
    accept()
    await send(14, fix, [fact(fix, '1100', hotel, 'income', '', { currency: 'USD', action: 'change', replaces: '1' })],
      { type: 'correction' })
    const active = memory.facts()
    check('B ' + fix, active.length === 1 && active[0]!.currency === 'USD' && localDay(active[0]!.validFrom) === '2027-05-04' &&
      memory.suggestions()[0]?.action === 'change', active)
  }
  for (const [phrase, language] of [['two days ago', 'en'], ['vor zwei Tagen', 'de'], ['il y a deux jours', 'fr'],
    ['hace dos días', 'es'], ['due giorni fa', 'it'], ['há dois dias', 'pt'], ['twee dagen geleden', 'nl']]) {
    const { send, memory } = trial(t)
    const message = 'I paid Dario Pellegatta 300 for the photo shoot ' + phrase
    const reply = await send('2027-06-09', message, [fact(message, '300', 'Dario Pellegatta', 'expense', phrase)], { language })
    const row = memory.facts()[0]!
    check('CD ' + language, row.kind === 'payment' && localDay(row.validFrom) === '2027-06-07' &&
      !reply.answer.includes('What day'), row)
  }
  const shop = trial(t)
  const sale = 'a guy from Trattoria Nord bought a template pack, 39, two days ago'
  await shop.send('2027-06-20', sale, [fact(sale, '39', 'Trattoria Nord')])
  const receipt = shop.memory.facts()[0]!
  check('C template pack', receipt.kind === 'payment' && localDay(receipt.validFrom) === '2027-06-18', receipt)
  const followup = trial(t)
  const unknown = 'Trattoria Nord paid 39 last week'
  await followup.send('2027-06-20', unknown, [fact(unknown, '39', 'Trattoria Nord', 'income', 'last week')])
  const yes = "yes june 18, that's right"
  await followup.send('2027-06-20', yes, [fact(yes, '', '', 'event')])
  check('C answer with other words', followup.memory.suggestions()[0]?.afterText.startsWith('2027-06-18') === true)
  const refund = trial(t)
  const message = 'I refunded two workshop seats to Osteria Serra, 50 euro, yesterday'
  const short = message.split(', yesterday')[0]!
  await refund.send('2027-06-15', message, [fact(short, '50', 'Osteria Serra', 'return')])
  check('D date outside quote', refund.memory.suggestions()[0]?.afterText.startsWith('2027-06-14') === true)
  const correction = 'the refund was yesterday, june 14, not today'
  const older = trial(t)
  await older.send('2027-06-15', short, [fact(short, '50', 'Osteria Serra', 'return')])
  const answer = await older.send('2027-06-15', correction, [fact(correction, '50', '', 'refund', 'yesterday', { action: 'change' })],
    { type: 'correction' })
  const corrected = older.memory.facts()[0]!
  check('BI date correction keeps refund direction', !answer.answer.includes('Which payment') &&
    corrected.amount === '-5000' && localDay(corrected.validFrom) === '2027-06-14', corrected)

  const agency = trial(t)
  const owner = 'Autumn Reyes'
  const paid = 'Casa Reyes paid the retainer, 700 euro, yesterday'
  await agency.send('2027-06-08', paid, [fact(paid, '700', 'Casa Reyes', 'income', 'yesterday')])
  agency.memory.decide(agency.memory.suggestions()[0]!.id, 'accept',
    'Autumn Reyes (Casa Reyes): retainer 700 EUR paid 2027-06-07, my edit')
  const ask = (day: string, question: string, op: string, subject: string, scope = 'party') =>
    agency.send(day, question, [], { operation: 'recall' }, marker(op, subject, scope))
  const list = 'list the payments from Autumn Reyes'
  both(check, 'I named season', await ask('2027-06-08', list, 'INCOME', owner), includes('2027-06-07', '€700'))
  const second = 'grazie! Autumn Reyes paid june, 700, today'
  await agency.send('2027-06-18', second, [fact(second, '700', owner, 'income', 'today')])
  agency.accept()
  both(check, 'G both names after edit', await ask('2027-06-21', list, 'INCOME', owner), includes('2027-06-07', '2027-06-18'))
  const before = 'Casa Reyes (Autumn Reyes): retainer 700 a month.'
  agency.page('agency/retainers', before)
  const future = 'Autumn Reyes goes to 750 a month from July'
  await agency.send('2027-06-16', future, [fact(future, '750', owner, 'rate', '',
    { about: 'map:agency/retainers', oldLine: before, action: 'change' })])
  agency.accept()
  both(check, 'E now and planned', await ask('2027-06-21', 'what is Autumn Reyes paying me now?', 'PRICE', owner),
    s => /700.*\n2027-07-01.*750/.test(s))
  both(check, 'E after change', await ask('2027-07-02', 'what is Autumn Reyes paying me now?', 'PRICE', owner),
    s => s.includes('750') && !s.includes('700'))
  agency.page('workshops', 'Workshops: Instagram for restaurants workshop, €25 per seat, 12 seats max. Held at my studio in Milan.')
  both(check, 'J original price without page notes', await ask('2027-06-09', 'what do I charge for workshops this month?', 'PRICE', 'workshops', 'topic'),
    s => s.includes('€25') && !/12 seats|Milan/.test(s))
  const newPrice = 'il workshop costa 30 a posto'
  await agency.send('2027-06-17', 'da adesso ' + newPrice, [fact(newPrice, '30', '', 'rate', '',
    { about: 'map:workshops', key: 'seat_price', oldLine: '€25 per seat', action: 'change' })])
  agency.accept()
  const page = readPage(agency.home, 'map:workshops')!.text
  check('H update only price', page.includes('€30 per seat, 12 seats max') && !page.includes('25'), page)
  both(check, 'HJ all prices', await ask('2027-06-21', 'what are all my prices?', 'PRICE', '', 'all'),
    s => s.includes('€30') && !/25|costa|12 seats|studio in Milan/.test(s))
  both(check, 'H Italian price', await ask('2027-06-21', 'quanto costa il workshop adesso?', 'PRICE', 'workshop', 'topic'),
    s => s.includes('€30') && !/costa|12 seats|Milan/.test(s))
  const order = 'workshop: Osteria Serra booked 6 seats at 25, 150, paid today'
  await agency.send('2027-06-08', order, [fact(order, '150', 'Osteria Serra', 'income', 'today')])
  both(check, 'J order details', await ask('2027-06-21', 'how many seats did osteria serra buy for the workshop and what did they pay',
    'INCOME', 'Osteria Serra'), includes('150', '6 ×', '25'))
  both(check, 'J English price', await ask('2027-06-21', 'what do I charge for workshops this month?', 'PRICE', 'workshops', 'topic'),
    s => s.includes('€30') && !/costa|12 seats|Milan/.test(s))
})

replay('lookup after edits, review and clarification', 13, async (t, check) => {
  const anna = 'Anna Smith paid me 200 EUR today'
  const jane = 'Anna Jones paid me 200 EUR today'
  const paid = (text: string) => fact(text, '200', text.split(' paid')[0], 'income', 'today')
  const collision = trial(t)
  for (const text of [anna, jane]) {
    await collision.send(20, text, [paid(text)])
    if (text === anna) collision.accept()
  }
  const pending = collision.memory.suggestions()[0]!
  assert.throws(() => collision.memory.decide(pending.id, 'accept', '2027-05-20: Anna Smith paid 200 EUR'), /already exists/)
  check('edited name would duplicate another receipt', collision.memory.suggestions()[0]?.id === pending.id &&
    collision.memory.facts().length === 2)

  const names = trial(t)
  await names.send(20, anna, [paid(anna)])
  names.memory.decide(names.memory.suggestions()[0]!.id, 'accept', '2027-05-20: Anna Jones paid 250 EUR')
  const nameQuery = async (name: string) => (await names.ask('What did ' + name + ' pay me?', marker('INCOME', name, 'party'))).answer
  check('shared first name edit', !(await nameQuery('Anna Smith')).includes('250') && (await nameQuery('Anna Jones')).includes('250'))
  const update = 'Anna Jones paid me 260 EUR, not 250'
  await names.send(21, update, [fact(update, '260', 'Anna Jones', 'income', '',
    { action: 'change', replaces: '1', text: 'Anna Jones paid 260 EUR' })], { type: 'correction' })
  names.accept()
  check('correction after name and amount edit', names.memory.facts().length === 1 && (await nameQuery('Anna Jones')).includes('260'))

  for (const change of ['Map', 'Forget', 'second call', 'second connection']) {
    const { memory, home, page, send, accept } = trial(t)
    for (const text of [anna, jane]) { await send(20, text, [paid(text)]); accept() }
    const changeData = () => {
      const id = memory.facts().find(f => f.person === 'Anna Smith')!.id
      if (change === 'Map') page('finance/income', memory.facts().find(f => f.person === 'Anna Jones')!.text)
      else if (change === 'second connection') {
        const second = new Memory(home)
        try { second.forget(id) } finally { second.close() }
      } else memory.forget(id)
    }
    const result = await send(21, 'What did I get in May?', () => {
      if (change === 'second call') changeData()
      return []
    }, { operation: 'income', scope: 'all', period: 'in May' }, () => {
      if (change !== 'second call') changeData()
      return marker('INCOME', '', 'all', { period: 'in May' })
    }, 'exam')
    check('fresh snapshot ' + change, !result.answer.includes('Smith') && result.answer.includes('Jones'), result.answer)
  }

  const dario = trial(t)
  const shoot = 'I paid Dario Pellegatta 300 for the photo shoot two days ago'
  await dario.send('2027-06-09', shoot, [fact(shoot, '300', 'Dario Pellegatta', 'expense', 'two days ago')])
  const another = 'got the 550 from Osteria Serra for june today'
  await dario.send('2027-06-09', another, [fact(another, '550', 'Osteria Serra', 'income', 'today')])
  const detail = 'the 300 was out, not in'
  const result = await dario.send('2027-06-09', 'Monday, june 7. ' + detail, [
    fact(detail, '300', 'Dario Pellegatta', 'expense', '', { action: 'change' })], { type: 'correction' })
  check('C confirmation after another payment', !result.answer.includes('?') &&
    dario.memory.facts().length === 2 && dario.memory.facts().some(f => f.flow === 'expense' &&
      f.amount === '30000' && localDay(f.validFrom) === '2027-06-07'), result)

  const late = trial(t)
  const original = 'I paid Dario Pellegatta 300 for the photo shoot last week'
  await late.send('2027-06-09', original, [fact(original, '300', 'Dario Pellegatta', 'expense', 'last week')])
  await late.send('2027-06-09', another, [fact(another, '550', 'Osteria Serra', 'income', 'today')])
  await late.send('2027-06-09', 'Monday, june 7. ' + detail, [
    fact(detail, '300', 'Dario Pellegatta', 'expense', '', { action: 'change' })], { type: 'correction' })
  check('C late answer without ID', late.memory.facts().some(f => f.kind === 'payment' && f.amount === '30000' &&
    localDay(f.validFrom) === '2027-06-07') && late.memory.facts().length === 2, late.memory.facts())
  const units = trial(t)
  const retainer = 'Hotel Lantana paid 1100 EUR today'
  await units.send(4, retainer, [fact(retainer, '1100', 'Hotel Lantana', 'income', 'today')])
  units.accept()
  const fix = "and Lantana's 1100 was dollars, not euro"
  await units.send(14, fix, [fact(fix, '1100', 'Hotel Lantana', 'income', '', { action: 'change', currency: 'USD' })],
    { type: 'correction' })
  check('B currency correction without ID', units.memory.facts().length === 1 && units.memory.facts()[0]!.currency === 'USD' &&
    localDay(units.memory.facts()[0]!.validFrom) === '2027-05-04')
  const client = trial(t)
  const offer = 'Casa Reyes (Autumn Reyes): retainer 700 a month.'
  client.page('business/agency/retainers', 'Retainers: Hotel Domenica: Retainer: 900/month. ' + offer + ' Hotel Lantana: retainer 1,100 USD monthly.')
  client.page('business/products/template-pack', 'Instagram template pack: template pack 39 EUR. Sold online, one-time purchase.')
  const future = 'Autumn Reyes goes to 750 a month from July'
  await client.send('2027-06-16', future, [fact(future, '750', 'Autumn Reyes', 'rate', '',
    { about: 'map:business/agency/retainers', oldLine: offer, action: 'change' })])
  client.accept()
  both(check, 'E party and per-month lookup', await client.send('2027-06-21',
    "what's autumn reyes paying me per month now, does it change?", [], { operation: 'recall' },
    marker('PRICE', 'autumn reyes', 'party', { unit: 'month' })), includes('700', '2027-07-01', '750'))
  both(check, 'HJ service pages', await client.send('2027-06-21', 'what are all my prices?', [], { operation: 'recall' },
    marker('PRICE', '', 'all')), text => includes('900', '700', '39', '1,100')(text) && !/Retainers:|Sold online/.test(text))
  const refund = trial(t)
  const statement = 'I refunded two workshop seats to Osteria Serra, 50 euro, yesterday'
  await refund.send('2027-06-15', statement, [fact(statement, '50', 'Osteria Serra', 'return')])
  const clarify = 'the refund was yesterday, june 14, not today'
  const reply = await refund.send('2027-06-15', clarify, [fact(clarify, '50', 'Osteria Serra', 'return', 'yesterday',
    { action: 'change' })], { type: 'correction' })
  check('B no needless question about already correct refund', !reply.answer.includes('?') &&
    refund.memory.suggestions().length === 1 && refund.memory.suggestions()[0]?.afterText.startsWith('2027-06-14') === true, reply)
})

replay('price sheet names, terms and amounts', 31, async (t, check) => {
  const cases: [string, string?][] = [
    ['1:1 coaching: 150 EUR per hour'], ['4-week course: 300 EUR'], ['3-month program, 900 EUR'],
    ['30 min call: 50 EUR'], ['Package of 10 photos: 200 EUR'], ['Logo design: 500 EUR', 'Logo design — €500'],
    ['Coaching: 50 EUR deposit, 300 total'], ['Reels: 250 EUR each, 5 for 1000'],
    ['Story post, 80 EUR, excl. VAT'], ['Mugs: 12 EUR each', 'Mugs — €12'],
    ['Workshop: 90 EUR per person', 'Workshop — €90 per person'],
    ['Retainer: 1200 EUR per month, min. 3 months'], ['UGC video 180 EUR', 'UGC video — €180'],
    ['Photo day (8 hours): 800 EUR'], ['180 EUR per month']
  ]
  const list = async (text: string) => {
    const { page, send } = trial(t)
    page('work/prices', text)
    return send(20, 'What are my prices?', [], { operation: 'rate', scope: 'all' }, marker('PRICE', '', 'all'))
  }
  const sheet = await list(cases.map(([line]) => '- ' + line).join('\n'))
  check('one entry per service', sheet.answer.split('\n').length === cases.length, sheet)
  for (const [line, expected = line] of cases) {
    both(check, 'list ' + line, sheet, includes(expected))
    both(check, line, await list(line), includes(expected))
  }
})

replay('review across pages and prior versions', 29, async (t, check) => {
  const calls = (text: string, extra = {}) => fact(text, '', '', 'detail', '',
    { about: 'map:work/calls', key: 'team calls', ...extra })
  const setup = async (count: number, stored = true) => {
    const x = trial(t)
    for (const p of ['calls', 'week', 'team'].slice(0, count)) x.page('work/' + p, 'Team calls at 9:00.\nKids at 8:00.\n')
    if (stored) await x.send(4, 'Team calls at 9:00', [calls('Team calls at 9:00')])
    const quote = 'Team calls are at 10:00 now'
    await x.send(5, quote, [calls('Team calls at 10:00', { quote, action: 'change', oldLine: 'Team calls at 9:00' })])
    return x
  }
  for (const order of ['accept first', 'reject first', 'three pages', 'reopen', 'both rejected']) {
    const { memory, home, send } = await setup(order === 'three pages' ? 3 : 2, order !== 'three pages')
    const cards = memory.suggestions()
    assert.equal(cards.length, order === 'three pages' ? 3 : 2)
    const reject = order === 'reject first' || order === 'both rejected'
    memory.decide(cards[0]!.id, reject ? 'reject' : 'accept')
    if (order === 'reopen') {
      memory.db.prepare("UPDATE suggestions SET status='rejected' WHERE id=?").run(cards[1]!.id)
      const other = new Memory(home)
      try { check(order, other.facts().some(f => f.text.includes('10:00'))) } finally { other.close() }
      continue
    }
    assert.equal(memory.suggestions().length, cards.length - 1)
    memory.decide(cards[1]!.id, order === 'three pages' || order === 'reject first' ? 'accept' : 'reject')
    if (cards[2]) memory.decide(cards[2].id, 'reject')
    const current = memory.facts()
    if (order === 'both rejected') {
      check(order, current.length === 1 && current[0]!.text.endsWith('9:00'), current)
      continue
    }
    check(order, current.length === 1 && current[0]!.text.endsWith('10:00') &&
      memory.approval(cards[0]!.fact).startsWith('Saved to'), current)
    const context = memory.recall('When are team calls?')
    const copy = cards.at(-1)!.about
    check(order + ' context', context.facts.some(f => f.text.includes('10:00')) &&
      !context.pages.some(p => p.text.includes('9:00')) && context.pages.some(p => p.text.includes('8:00')) &&
      readPage(home, reject ? cards[0]!.about : copy)!.text.includes('9:00'), context.pages)
    if (order === 'accept first') {
      const quote = 'Team calls are at 11:00'
      await send(10, quote, [calls('Team calls at 11:00', { quote, action: 'change', oldLine: 'Team calls at 10:00.' })])
      check('next change', memory.suggestions().some(s => s.beforeText.includes('10:00')))
    }
  }
  const reject = (memory: Memory) => memory.decide(memory.suggestions()[0]!.id, 'reject')
  for (const [prefix, old, next, kind] of [
    ['My studio day is ', 'Friday', 'Thursday', 'detail'],
    ['My accountant is ', 'Eva', 'Tom', 'person'],
    ['I edit videos in ', 'Resolve', 'Premiere', 'detail']
  ] as const) {
    const { send, memory } = trial(t)
    const value = (name: string, action: string, replaces = '') =>
      fact(prefix + name, '', kind === 'person' ? name : '', kind, '', { action, replaces, key: 'property' })
    await send(4, prefix + old, [value(old, 'keep')])
    assert.equal(memory.suggestions().length, 0)
    await send(5, prefix + next, k => [value(next, 'change', k[0]!.id)])
    reject(memory)
    check(prefix, memory.facts().length === 1 && memory.facts()[0]!.text.includes(old), memory.facts())
  }
  const pay = (amount: number) => fact('Anna paid me ' + amount + ' EUR today', String(amount), 'Anna', 'income', 'today')
  const fix = (x: Trial, amount: number) => x.send(21, 'Sorry, Anna paid ' + amount + ' EUR',
    k => [fact('Anna paid ' + amount + ' EUR', String(amount), 'Anna', 'income', '',
      { action: 'change', replaces: k.find(f => f.flow)!.id })], { type: 'correction' })
  for (const mode of ['pending', 'accepted', 'forget', 'restated', 'remove', 'remove pending']) {
    const x = trial(t)
    const { memory, send, accept } = x
    await send(20, pay(200).text, [pay(200)])
    if (mode === 'restated') {
      const first = memory.suggestions()[0]!
      reject(memory)
      assert.throws(() => memory.decide(first.id, 'accept'), /pending/)
      await send(20, pay(200).text, [pay(200)])
      check(mode, memory.facts().length === 1 && memory.suggestions().length === 1)
      continue
    }
    if (!mode.includes('pending')) accept()
    if (mode.startsWith('remove')) {
      const text = 'Anna never paid me 200 EUR'
      await send(21, text, k => [fact(text, '200', 'Anna', 'income', '', { action: 'remove', replaces: k[0]!.id })],
        { type: 'correction' })
      if (mode === 'remove') reject(memory)
      check(mode, !memory.suggestions().length && memory.facts().some(f => f.kind === 'payment') === (mode === 'remove'))
      continue
    }
    await fix(x, 250)
    if (mode === 'accepted') { accept(); await fix(x, 300) }
    reject(memory)
    if (mode === 'accepted') {
      check('approved correction survives', memory.facts()[0]?.amount === '25000')
      await fix(x, 320)
      accept()
      check('later correction', memory.facts().length === 1 && memory.facts()[0]?.amount === '32000')
    } else if (mode === 'pending') {
      assert.equal(memory.facts().length, 0)
      await send(21, pay(250).text, [pay(250)])
      check(mode, memory.facts()[0]?.amount === '25000' && memory.suggestions().length === 1)
    } else {
      memory.forget(memory.facts()[0]!.id)
      check(mode, !memory.facts(true).length && !memory.recent('work', true).length)
    }
  }

  const order = trial(t)
  const mugs = 'Anna ordered 3 mugs today'
  await order.send(4, mugs, [fact(mugs, '', 'Anna', 'event', 'today', { quantity: '3', action: 'keep' })])
  await order.send(5, pay(200).text, k => [{ ...pay(200), action: 'change', replaces: k[0]?.id }])
  reject(order.memory)
  check('unpaid order', order.memory.facts().some(f => f.text.includes('mugs')))

  const missing = trial(t)
  const prior = 'Anna paid me 200 EUR last month'
  await missing.send(20, prior, [fact(prior, '200', 'Anna', 'income', 'last month')])
  await missing.send(20, 'On 12 April', [], { type: 'statement' })
  reject(missing.memory)
  check('reject added day', missing.memory.facts()[0]?.kind === 'undated')
  const currency = trial(t)
  const simple = 'Anna paid me 200 today'
  await currency.send(20, simple, [fact(simple, '200', 'Anna', 'income', 'today')])
  currency.accept()
  await currency.send(20, 'USD', [], { type: 'statement' })
  reject(currency.memory)
  check('reject currency', currency.memory.facts()[0]?.amount === '20000' && !currency.memory.facts()[0]?.currency)

  const joint = trial(t)
  const ben = 'Ben paid me 300 EUR today'
  await joint.send(20, pay(200).text + ' and ' + ben, [pay(200), fact(ben, '300', 'Ben', 'income', 'today')])
  const dismissed = joint.memory.suggestions()[0]!
  reject(joint.memory)
  joint.memory.forget(dismissed.fact)
  joint.accept()
  check('forget rejected sibling', joint.memory.facts().length === 1 && joint.memory.facts()[0]?.person === 'Ben')

  for (const kind of ['plan', 'price']) {
    const x = trial(t)
    const value = (n: number) => kind === 'price' ? 'Coaching is ' + n + ' EUR per hour' : 'Team calls at ' + n + ':00'
    const rule = (n: number, extra = {}) => kind === 'price'
      ? fact(value(n), String(n), '', 'rate', '', extra) : calls(value(n), extra)
    const first = kind === 'price' ? 100 : 9
    await x.send(4, value(first), [rule(first)])
    x.accept()
    for (const n of kind === 'price' ? [120] : [10, 11]) {
      const quote = value(n) + ' from 1 June'
      await x.send(5, quote, k => [rule(n, { quote, action: 'change', oldLine: value(first),
        replaces: k[0]!.id, valid_from: '2027-06-01' })])
      if (n === 10) x.accept()
      else reject(x.memory)
    }
    process.env.ALRAI_NOW = '2027-06-15T09:00'
    check(kind, x.memory.facts().length === 1 && x.memory.facts()[0]!.text.includes(value(kind === 'price' ? 100 : 10)),
      x.memory.facts())
  }
  const reflect = trial(t)
  const preference = fact('Prefers short captions', '', '', 'preference', '',
    { quote: 'I prefer short captions', key: 'captions', action: 'keep' })
  for (const day of [4, 5, 6]) await reflect.send(day, preference.quote, [preference])
  reflect.memory.reflect()
  reject(reflect.memory)
  check('reflected preference dismissed', !reflect.memory.facts().length)
  await reflect.send(7, preference.quote, [preference])
  check('preference restated', reflect.memory.facts().length === 1)
  const task = trial(t)
  await task.send(20, 'Write a reminder to self: calls Mon/Wed, I stop at 19:00', [
    calls('Calls are on Mon/Wed', { quote: 'calls Mon/Wed' }),
    fact('Stops at 19:00', '', '', 'preference', '', { quote: 'I stop at 19:00' })
  ], { type: 'request', request: 'Write a reminder to self' })
  check('facts in request', task.memory.facts().length === 2)
  const request = 'Write a mail to Ben that he owes me 500 EUR'
  await task.send(20, request, [fact('Ben owes 500 EUR', '500', 'Ben', 'unpaid', '', { quote: 'he owes me 500 EUR' })],
    { type: 'request', request })
  check('debt in request', task.memory.facts().some(f => f.kind === 'unpaid'))
})

replay('same or new payment decisions', 40, async (t, check) => {
  const anna = 'Anna paid me 200 EUR today'
  const again = 'Anna paid me another 200 EUR today'
  const ben = 'Ben paid me 300 EUR today'
  const pay = (quote: string, extra = {}) => fact(quote.replace(' me ', ' '), quote.includes('Anna') ? '200' : '300',
    quote.includes('Anna') ? 'Anna' : 'Ben', 'income', 'today', { quote, currency: 'EUR', ...extra })
  const setup = async (original = anna) => {
    const x = trial(t)
    await x.send(20, original, [pay(original)])
    x.accept()
    return x
  }
  for (const [first, second, distinct] of [
    [anna + ' for the logo', again + ' for the logo'],
    [anna + ' for the session', anna + ' for a second session'],
    [anna + ' for the first session', anna + ' for the second session', true],
    [anna + ' for coaching', anna.replace('today', 'again today') + ' for coaching'],
    [anna + ' for coaching', anna + ' for the coaching of her sister'],
    [anna, again]
  ] as const) {
    const { memory, send } = await setup(first)
    const result = await send(20, second, [pay(second)])
    check(second, distinct ? memory.facts().length === 2 :
      result.answer.includes('same €200 from Anna') && memory.facts().length === 1 &&
      memory.suggestions()[0]?.status === 'unclear', result)
  }
  const short = await setup(anna + ' for the logo')
  const clause = again + ' for the logo'
  const result = await short.send(20, clause, [pay(clause, { text: 'Anna paid 200 EUR for the logo' })])
  check('qualifier only in quote', result.answer.includes('same €200'), result)
  for (const variant of ['same text', 'repeat', 'repeat with ID']) {
    const { memory, send } = await setup()
    const quote = variant === 'same text' ? anna : again
    const reply = await send(20, quote, k => [pay(quote, {
      action: variant === 'same text' ? 'add' : 'repeat', replaces: variant.endsWith('ID') ? k[0]!.id : ''
    })])
    check('visible ' + variant, includes('Anna', '€200', '2027-05-20', 'counted once')(reply.answer) &&
      !memory.suggestions().length && memory.facts().length === 1, reply)
    const answer = await send(20, "No, it's another one", [], { type: 'statement', confirmation: 'new' })
    check('reverse ' + variant, memory.facts().length === 2 && memory.suggestions().length === 1 &&
      answer.answer.includes('Waiting for your OK'), answer)
  }
  const ask = async () => {
    const x = await setup()
    await x.send(20, again, [pay(again)])
    return x
  }
  for (const confirmation of ['new', 'same']) {
    const { send, memory, accept } = await ask()
    const text = confirmation === 'new' ? 'A new one' : 'The same'
    await send(20, text, [], { type: 'statement', confirmation })
    accept()
    const list = await send(20, 'What did I receive?', [], { operation: 'recall' }, marker('INCOME', '', 'all'))
    check(text, list.answer.match(/€200/g)?.length === (confirmation === 'new' ? 2 : 1), list)
    const joint = await ask()
    await joint.send(20, text + '. And ' + ben, [pay(ben)], { type: 'statement', confirmation })
    const rows = joint.memory.facts()
    check(text + ' plus Ben', rows.length === (confirmation === 'new' ? 3 : 2) &&
      rows.some(f => f.person === 'Ben' && f.amount === '30000'), rows)
  }
  for (const response of ['Yes', 'What is the weather?']) {
    const { send, memory, home } = await ask()
    const reply = await send(20, response, [], { confirmation: 'unclear' })
    const second = await send(20, 'Hello')
    check(response, reply.answer.includes("I haven't added it yet.") && !second.answer.includes('added it') &&
      memory.facts().length === 1, reply)
    const reopened = new Memory(home)
    try {
      check('still open ' + response, reopened.suggestions().length === 1 &&
        reopened.suggestions()[0]?.status === 'unclear' && reopened.facts().length === 1)
    } finally { reopened.close() }
    await send(21, 'It was a new one', [], { type: 'statement', confirmation: 'new' })
    check('late ' + response, memory.facts().length === 2 && memory.facts().every(f => localDay(f.validFrom) === '2027-05-20'))
  }
  const reversal = await ask()
  await reversal.send(20, 'The same', [], { type: 'statement', confirmation: 'same' })
  await reversal.send(20, 'Actually, a different one', [], { type: 'statement', confirmation: 'new' })
  check('reverse a same decision', reversal.memory.facts().length === 2)
  const distinct = await setup(anna + ' for the logo')
  const banner = anna + ' for the banner'
  await distinct.send(20, banner, k => [pay(banner, { action: 'repeat', replaces: k[0]!.id })])
  check('different item labelled repeat', distinct.memory.facts().length === 2, distinct.memory.facts())
  const unrelated = await setup()
  await unrelated.send(20, again + ' and ' + ben, [pay(again), pay(ben)])
  check('only the confirmed clause in summary', unrelated.memory.episodes().some(e => e.summary.includes('Ben') &&
    !e.summary.includes('another')))
  await unrelated.send(20, 'A new one', [], { type: 'statement', confirmation: 'new' })
  const cards = unrelated.memory.suggestions()
  check('two independent clauses', unrelated.memory.facts().length === 3 && cards.length === 2 &&
    cards.every(s => s.afterText.includes('Anna') !== s.afterText.includes('Ben')), cards)
  for (const split of [false, true]) {
    const { memory, send, accept } = await setup()
    await send(20, ben, [pay(ben)])
    accept()
    const other = ben.replace('300', 'another 300')
    const question = await send(20, again + ' and ' + other, [pay(again), pay(other)])
    check('two questions ' + split, includes('€200 from Anna', '€300 from Ben')(question.answer) &&
      memory.suggestions().filter(s => s.status === 'unclear').length === 2, question)
    const decision = split ? { confirmations: [{ id: '2', decision: 'new' }, { id: '1', decision: 'same' }] } :
      { confirmation: 'new' }
    await send(20, split ? 'Ben is new. Anna is the same.' : 'Both are new', [], { type: 'statement', ...decision })
    const rows = memory.facts()
    check('both settled ' + split, rows.length === (split ? 3 : 4) && rows.filter(f => f.person === 'Ben').length === 2 &&
      memory.suggestions().every(c => c.status === 'pending'), rows)
  }
  const correction = await ask()
  await correction.send(20, 'The same one, but it was 250 EUR', k =>
    [fact('it was 250 EUR', '250', 'Anna', 'income', '', { action: 'change', replaces: k.find(x => x.person === 'Anna')!.id })],
    { type: 'correction', confirmation: 'same' })
  check('same with correction', correction.memory.facts().length === 1 && correction.memory.facts()[0]?.amount === '25000' &&
    correction.memory.suggestions()[0]?.action === 'change', correction.memory.facts())
  const rule = await setup()
  const calls = 'Team calls are at 9:00'
  await rule.send(20, again + '. ' + calls, [pay(again), fact(calls, '', '', 'detail', '', { about: 'map:work/calls' })])
  await rule.send(20, 'New', [], { type: 'statement', confirmation: 'new' })
  check('rule separate', rule.memory.suggestions().length === 2 &&
    !rule.memory.suggestions().find(c => c.afterText.includes('Anna'))?.afterText.includes('calls'))
  for (const decision of ['edit', 'reject', 'tomorrow', 'accept question', 'dismiss question', 'forget', 'echo']) {
    const { memory, send } = await ask()
    if (decision === 'forget') {
      memory.forget(memory.facts()[0]!.id)
      check('forget clears question', !memory.suggestions().length && !memory.confirmations('work').length)
      continue
    }
    if (decision.endsWith('question')) {
      const add = decision.startsWith('accept')
      memory.decide(memory.suggestions()[0]!.id, add ? 'accept' : 'reject')
      check(decision, memory.facts().length === (add ? 2 : 1) && memory.facts().some(f => !f.text.includes('another')) &&
        !memory.suggestions().length)
      continue
    }
    const echo = decision === 'echo'
    await send(decision === 'tomorrow' ? 21 : 20, echo ? 'New. ' + again : 'New', echo ? [pay(again)] : [],
      { type: 'statement', confirmation: 'new' })
    const card = memory.suggestions()[0]!
    if (decision === 'edit') memory.decide(card.id, 'accept', '2027-05-20: Anna paid 200 EUR for the banner')
    if (decision === 'reject') memory.decide(card.id, 'reject')
    check(decision, memory.facts().length === (decision === 'reject' ? 1 : 2) &&
      (decision !== 'edit' || memory.facts().some(f => f.text.includes('banner'))) &&
      memory.facts().every(f => localDay(f.validFrom) === '2027-05-20') && !memory.confirmations('work').length)
  }
})

replay('review trace boundaries', 11, async (t, check) => {
  const prior = process.env.ALRAI_TRACE
  t.after(() => {
    if (prior === undefined) delete process.env.ALRAI_TRACE
    else process.env.ALRAI_TRACE = prior
  })
  const { home, memory, send, page } = trial(t)
  const trace = join(home, 'memory', 'trace.jsonl')
  for (const value of [undefined, '0', 'true', '']) {
    if (value === undefined) delete process.env.ALRAI_TRACE
    else process.env.ALRAI_TRACE = value
    await send(20, 'hello')
    check('off ' + String(value), !existsSync(trace))
  }
  process.env.ALRAI_TRACE = '1'
  page('people/zorblax', 'Zorblax lives in Quuxville.')
  const text = 'Zorblax paid me 737 EUR today for the Wibblecake'
  const value = fact(text, '737', 'Zorblax', 'income', 'today', { about: 'map:people/zorblax' })
  await send(20, text, [value])
  memory.decide(memory.suggestions()[0]!.id, 'accept', '2027-05-20: Zorblax paid 747 EUR for the Wibblecake')
  const log = () => readFileSync(trace, 'utf8')
  check('edited receipt', log().includes('"edited":true') && !log().includes('747 EUR'))
  const noise = 'Zorblax'
  await send(20, text, [{ ...value, action: noise, kind: noise, replaces: noise, price: noise, valid_from: noise,
    currency: noise, amount: '4929123412341234' }], { operation: noise, subject: 'Quuxville', language: noise,
    matches: [noise], period: noise, confirmation: noise, request: 'Wibblecake' },
  'Zorblax says hi [PRICE]{"subject":"Zorblax","period":"Wibblecake","unit":"Zorblax","offers":["Zorblax"]}')
  check('only structured labels', !/zorblax|quux|wibble|map:|people|4929|says|paid/i.test(log()))
  const before = log()
  await send(20, 'my password is synthetic-test-credential')
  await send(20, 'the pin for Zorblax is 9182', [fact('pin 9182', '', '', 'detail')], { type: 'secret' })
  check('private turns', log() === before)
  await send(20, 'Zorblax broke the model', () => { throw new Error('Zorblax provider error') })
  check('provider error', !/zorblax|provider error/i.test(log()))
  const forgotten = memory.facts()[0]!
  const original = JSON.parse(log().split('\n')[0]!)
  await send(21, 'What did Zorblax pay?', [], { operation: 'recall' }, marker('INCOME', 'Zorblax', 'party'))
  const lookup = JSON.parse(log().trim().split('\n').at(-1)!)
  const other = 'Nora paid 486 EUR today'
  await send(22, other, [fact(other, '486', 'Nora', 'income', 'today')])
  const separate = memory.suggestions().find(s => s.afterText.includes('Nora'))!
  memory.decide(separate.id, 'accept')
  delete process.env.ALRAI_TRACE
  memory.forget(forgotten.id)
  check('forget removes source, amounts, dates, uses and decisions',
    [forgotten.id, original.turn, original.cards[0].id, lookup.turn, '"737"', '"73700"', '"2027-05-20"']
      .every(value => !log().includes(value)))
  check('unrelated payment and decision survive', includes(separate.fact, separate.id, '"48600"', '"2027-05-22"')(log()))
  const count = log().trim().split('\n').length
  process.env.ALRAI_TRACE = '1'
  await send(23, 'hello')
  check('fresh after forget', log().trim().split('\n').length === count + 1)
})

// The first surviving trace turn follows Forget on day 11. Earlier
// ingestion cases use the transcript + persisted records and exercise
// the new sale/tentative contract. No original labels survive for these.
const incomePage = 'map:business/finance/income'
const seatSale = 'sold two course seats three days ago, 249 each'
const packageSale = 'Lina Okafor took the 3-call package last Monday, 400 total'
const jointCall = 'May Jansen paid me 150 for a strategy call today'
const jointNotes = '150 for the follow-up notes'
const sponsor = 'Sunday Capital paid 900 euro for the sponsor video, the transfer came in today'
const correctionUSD = 'that 900 from Sunday Capital was dollars, not euros'
const ruben = 'Ruben Dekker booked 3 strategy calls at 150 each and paid 450 today'

function business(t: TestContext) {
  const x = trial(t)
  x.page('business/finance/income', 'Income: agent commissions, course sales, strategy calls, channel sponsor. Some in EUR, some in USD.')
  x.page('business/course', 'Online property investing course. Price: course 249.')
  x.page('business/strategy-calls', 'Paid 1:1 strategy calls. Strategy call: €150 per call. 3-call package 400.')
  return x
}
const sale = (text: string, amount: string, person: string, when: string, quantity = '') =>
  fact(text, '', person, 'sale', when, { quantity, unit_price: quantity ? amount : '', total: quantity ? '' : amount, about: person ? 'map:business/strategy-calls' : 'map:business/course' })
const received = (text: string, amount: string, person: string, when = 'today', extra = {}) =>
  fact(text, amount, person, 'income', when, { about: incomePage, ...extra })
const twoCalls = [received(jointCall, '150', 'May Jansen'), received(jointNotes, '150', '', '')]
const usd = received(correctionUSD, '900', 'Sunday Capital', '', { currency: 'USD', action: 'correction' })

replay('business diary before trace reset', 20, async (t, check) => {
  const { memory, send, accept } = business(t)
  await send('2027-06-29', ruben, [received(ruben, '450', 'Ruben Dekker')])
  const edited = '2027-06-28: Ruben Dekker booked 3 strategy calls at 150 each and paid 450'
  memory.decide(memory.suggestions()[0]!.id, 'accept', 'add to Business → Finance → Income: ' + edited)
  check('edited date and CLI heading', memory.facts()[0]?.text === edited && localDay(memory.facts()[0]!.validFrom) === '2027-06-28')
  const open = 'the agency paid my commission for the Jordaan flat today'
  const later = "I'll send the amount later"
  const first = await send('2027-06-30', open + ', ' + later, [received(open, '', 'the agency', 'today', { action: 'keep' }),
    fact(later, '', '', 'detail', '', { action: 'keep' })])
  check('deferred amount', !first.answer.includes('?') && !memory.suggestions().length, first)
  await send('2027-06-30', seatSale, [sale(seatSale, '249', '', 'three days ago', '2')])
  const card = memory.suggestions()[0]
  check('two seats, one receipt', memory.facts().some(f => f.amount === '49800' && f.flow === 'income') &&
    card?.about === incomePage && card.afterText.startsWith('2027-06-27:') && !card.afterText.includes('days ago'), card)
  accept()
  await send('2027-07-01', sponsor, [received(sponsor, '900', 'Sunday Capital', 'today', { currency: 'EUR' })])
  accept()
  await send('2027-07-01', jointCall + ' and ' + jointNotes, twoCalls)
  check('shared payer on both cards', memory.suggestions().length === 2 &&
    memory.suggestions().every(c => c.afterText.includes('May Jansen')), memory.suggestions())
  accept()
  const might = 'she might pay 300 next time, not sure yet'
  const lead = 'Lina asked about the package'
  await send('2027-07-02', lead + ', ' + might, [fact(lead, '', 'Lina Okafor', 'event', '', { action: 'keep' }),
    fact(might, '300', 'Lina Okafor', 'tentative')])
  check('tentative', memory.facts().some(f => f.text === might && !f.flow && !f.amount) && !memory.suggestions().length)
  await send('2027-07-03', correctionUSD, [usd])
  const prior = memory.facts().filter(f => f.person === 'Sunday Capital')
  check('two currencies, one earlier receipt', prior.length === 1 && prior[0]?.currency === 'USD' &&
    localDay(prior[0].validFrom) === '2027-07-01' && memory.suggestions()[0]?.action === 'change', prior)
  accept()
  const amount = 'the Jordaan commission came to 4850 euro'
  await send('2027-07-04', amount, k => [received(amount, '4850', '', '', {
    action: 'change', replaces: k.find(x => x.text.includes('Jordaan'))?.id, oldLine: open
  })], { type: 'correction' }, 'OK', 'late')
  const proposal = memory.suggestions()[0]
  check('late commission', proposal?.afterText.startsWith('2027-06-30:') === true &&
    !proposal.reason.includes('separate note') && memory.facts().some(f => f.amount === '485000'), proposal)
  accept()
  for (const q of ['whats the course price', "what's the course price?"]) {
    both(check, q, await send('2027-07-06', q, [], { operation: 'rate' }, marker('PRICE', 'course')),
      s => includes('course', '249')(s) && !s.includes('Online property'))
  }
  both(check, 'Dutch receipt', await send('2027-07-04', 'hoeveel heb ik van Ruben Dekker gekregen?', [],
    { operation: 'recall' }, marker('INCOME', 'Ruben Dekker', 'party', { language: 'nl' })),
  includes('Ontvangen van', '450', 'valuta onbekend'))
  await send('2027-07-08', packageSale, [sale(packageSale, '400', 'Lina Okafor', 'last Monday')])
  check('package total', memory.suggestions()[0]?.about === incomePage &&
    memory.suggestions()[0]?.afterText.startsWith('2027-07-05:') === true &&
    memory.facts().some(f => f.amount === '40000'), memory.suggestions())
  accept()
  const thanks = 'dank je Ruben, je 150 is binnen, top'
  await send('2027-07-08', thanks, [received(thanks, '150', 'Ruben Dekker', '')], { language: 'nl' })
  check('receipt without greeting', memory.suggestions()[0]?.afterText.includes('Ruben Dekker') === true &&
    !/dank|top/.test(memory.suggestions()[0]!.afterText), memory.suggestions())

  const different = business(t)
  await different.send('2027-07-01', jointCall + '. ' + jointNotes, twoCalls)
  check('no party across sentences', different.memory.facts().some(f => !f.person))
  const unrelated = 'Lina Okafor asked about 3 calls at 400'
  await different.send('2027-07-03', unrelated, [fact(unrelated, '400', 'Lina Okafor', 'event')])
  check('inquiry is not a payment', !different.memory.facts().some(f => f.amount === '40000'))
  await different.send('2027-07-03', seatSale, [sale(seatSale, '249', '', 'three days ago', '3')])
  check('the date is not a quantity', !different.memory.facts().some(f => f.amount === '74700'))
  const other = business(t)
  await other.send('2027-07-01', sponsor, [received(sponsor, '900', 'Sunday Capital', 'today', { currency: 'EUR' })])
  const next = 'Sunday Capital paid 900 dollars today'
  await other.send('2027-07-03', next, [received(next, '900', 'Sunday Capital', 'today', { currency: 'USD' })])
  check('new payment in another currency', other.memory.facts().length === 2)
  const another = 'the third client bought two prints yesterday, 80 each'
  await other.send('2027-07-03', another, [sale(another, '80', '', 'yesterday', '2')])
  check('different unit sale', other.memory.facts().some(f => f.amount === '16000' && localDay(f.validFrom) === '2027-07-02'))
  check('no extra cards on a price lookup', !memory.suggestions().some(s => s.about.endsWith('/course')))
  // The earlier app stored this exact second clause without a name.
  const legacy = business(t)
  await legacy.send('2027-07-01', jointCall + ' and ' + jointNotes, twoCalls)
  const tail = legacy.memory.facts().find(f => f.text.includes('follow-up'))!
  const original = '2027-07-01: ' + jointNotes
  legacy.memory.db.prepare('UPDATE facts SET text=?,person=NULL WHERE id=?').run(original, tail.id)
  legacy.memory.db.prepare('UPDATE suggestions SET afterText=? WHERE fact=?').run(original, tail.id)
  legacy.accept()
  const list = await legacy.send('2027-07-03', 'list the payments from May Jansen', [], { type: 'request', operation: 'recall' },
    marker('INCOME', 'May Jansen', 'party'))
  both(check, '26 and 35 legacy unnamed second clause', list, includes('strategy call', 'follow-up notes'))
  check('legacy read never rewrites data', legacy.memory.facts().find(f => f.id === tail.id)?.person === null)
})

// Line numbers refer to the surviving local trace. Replay its structured
// fields with picks remapped by receipt, since IDs are fresh in each home.
// Free text and offer selections aren't in the trace and come from the Map,
// stored receipts and transcript. Seed earlier payments through chat.
replay('business diary surviving labels and exam', 16, async (t, check) => {
  const { page, send, accept, memory } = business(t)
  const commission = 'Commission per sale: a percentage of the sale price, paid by the agency after closing.'
  const channel = 'Income from ads and channel sponsors.'
  page('business/real-estate/commissions', commission + ' The agency pays me, not the buyer.')
  page('business/youtube', 'Property investing YouTube channel. ' + channel + ' Editing by Daan de Vries.')
  const record = async (date: string, text: string, items: object[]) => {
    await send(date, text, items)
    accept()
  }
  const may = 'May Jansen paid me 150 for a strategy call yesterday, the transfer came in'
  await record('2027-06-28', may, [received(may, '150', 'May Jansen', 'yesterday')])
  await send('2027-06-29', ruben, [received(ruben, '450', 'Ruben Dekker')])
  memory.decide(memory.suggestions()[0]!.id, 'accept',
    'add to Business → Finance → Income: 2027-06-28: Ruben Dekker booked 3 strategy calls at 150 each and paid 450')
  const lina = 'Lina Okafor paid me 150 yesterday for the strategy call we did last week'
  await record('2027-06-29', lina, [received(lina, '150', 'Lina Okafor', 'yesterday')])
  await record('2027-06-30', seatSale, [sale(seatSale, '249', '', 'three days ago', '2')])
  await record('2027-07-01', sponsor, [received(sponsor, '900', 'Sunday Capital', 'today', { currency: 'EUR' })])
  await record('2027-07-01', jointCall + ' and ' + jointNotes, twoCalls)
  const rate = 'from September a strategy call is 175'
  await record('2027-07-02', rate, [fact(rate, '175', '', 'rate', '', { about: 'map:business/strategy-calls',
    valid_from: '2027-09-01', action: 'change', key: 'strategy_call_rate', oldLine: 'Strategy call: €150 per call.' })])
  await record('2027-07-03', correctionUSD, [usd])
  const refund = 'refunded one course buyer, 249'
  await record('2027-07-05', refund, [fact(refund, '249', '', 'return', '', { currency: 'EUR' })])
  const call = 'Priya Raman paid me 150 for the call today'
  await record('2027-07-06', call, [received(call, '150', 'Priya Raman')])
  await record('2027-07-08', packageSale, [sale(packageSale, '400', 'Lina Okafor', 'last Monday')])
  const paid = 'Priya Raman betaalde twee dagen geleden 300 voor twee calls'
  const lens = 'gisteren een nieuwe lens gekocht, 1200 euro'
  await send('2027-07-09', paid, [received(paid, '300', 'Priya Raman', 'twee dagen geleden',
    { currency: 'EUR', text: 'Priya Raman betaalde €300 voor twee strategiegesprekken.' })],
  { type: 'statement', scope: 'party', subject: 'Priya Raman', language: 'nl' }, 'OK', 'money')
  check('2 Dutch incoming', memory.suggestions()[0]?.afterText.startsWith('2027-07-07:') === true)
  accept()
  await send('2027-07-09', lens, [fact(lens, '1200', '', 'expense', '',
    { about: 'map:business/finance/spending', currency: 'EUR' })], { type: 'statement', scope: 'topic', language: 'nl' }, 'OK', 'money')
  check('4 Dutch expense', memory.suggestions()[0]?.afterText.startsWith('2027-07-08:') === true)
  accept()

  const exam = (request: string, subject: string, picks: RegExp[], scope = 'party', chat = {}, extract = {}, op = 'INCOME') =>
    send('2027-07-12', request, [], { type: 'question', operation: 'recall', scope, language: 'en', request,
      matches: [], subject, ...extract }, k => marker(op, subject, scope, { language: 'en',
      matches: picks.map(re => k.find(f => re.test(f.text))?.id).filter(Boolean), ...chat }), 'exam')
  both(check, '24 seats, conflicting refund pick', await exam('what did the two course seats bring in, and what day did I sell them',
    'two course seats', [/two course seats/], 'topic', { total: true }, { operation: 'income', subject: 'course seats', matches: ['2'] }),
  s => includes('2027-06-27', '498')(s) && !s.includes('Refund'))
  both(check, '25 currency', await exam('what currency did Sunday Capital pay the sponsor video in',
    'Sunday Capital', [/Sunday Capital/], 'party', {}, { subject: '' }), s => includes('07-01', '$900')(s) && !s.includes('€900'))
  both(check, '26 equal payments, one pick', await exam('which payments came in from May Jansen on 1 July',
    'May Jansen', [/07-01.*strategy call/], 'party', {}, { matches: ['1'], period: '1 July' }),
  s => s.match(/07-01/g)?.length === 2 && includes('strategy call', 'follow-up notes')(s) && !s.includes('06-27'))
  both(check, '27 actual refund', await exam('how much was the refund to the course buyer and does it change the course price',
    'course buyer', [/refunded/], 'topic', { refund: true }, { subject: '', matches: ['1'] }), includes('07-05', '249'))
  both(check, '28 price today', await exam('whats my strategy call price now', 'strategy call', [], 'topic', {},
    { operation: 'rate' }, 'PRICE'), s => s.includes('150') && !s.includes('175'))
  both(check, '29 price later', await exam('what do I charge for a strategy call from September?', 'strategy call',
    [], 'topic', {}, { subject: '' }, 'PRICE'), includes('175'))
  both(check, '30 package', await exam('how much did Lina pay for her 3-call package, and when', '', [/3-call package/]),
    includes('07-05', '400'))
  both(check, '32 Dutch receipt picked in English', await exam('when did Priya Raman pay for her two calls',
    'Priya Raman', [/strategiegesprekken/]), includes('07-07', '300', '07-06', '150'))
  both(check, '33 lens', await exam('what did the new lens cost and when did I buy it', 'new lens', [/lens/],
    'topic', {}, { matches: ['1'] }, 'EXPENSE'), s => includes('07-08', 'new lens', '1,200')(s) && !/gekocht|euro/.test(s))
  both(check, '34 exclude returns from earnings', await exam('how much did I make in July?', '', [], 'all', { total: true },
    { operation: 'income', period: 'July' }), s => s.includes('Money plugin') && !/Refund|249/.test(s))
  both(check, '35 all three payments', await exam('list the payments from May Jansen', 'May Jansen',
    [/07-01.*strategy call/, /06-27.*May Jansen/], 'party', {}, { type: 'request', scope: 'party', operation: 'recall' }),
  s => s.match(/150/g)?.length === 3 && includes('06-27', 'follow-up notes')(s))
  both(check, '40 Dutch receipt', await exam('wanneer heeft Ruben Dekker zijn drie calls betaald', 'Ruben Dekker',
    [/450/], 'party', { language: 'nl' }, { language: 'nl', matches: ['1'] }),
  s => includes('Ontvangen van', '450', '06-28')(s) && !s.includes('Payments'))
  for (const offers of [[], [commission, channel, 'Strategy call: €150 per call.', 'Price: course 249.', '3-call package 400.']]) {
    both(check, '44 product list ' + offers.length, await exam('what are all my prices?', '', [], 'all',
      { offers }, { subject: 'prices' }, 'PRICE'), s => includes('150', '400', '249')(s) && !/Commission|sponsors|1200/.test(s) &&
        (!s.includes('175') || /150[^\n]*175 from 2027-09-01/.test(s) && s.match(/175/g)?.length === 1))
  }
})

replay('review payment decisions and edits', 25, async (t, check) => {
  const anna = 'Anna paid me 200 EUR today'
  const second = 'Anna paid me another 200 EUR today'
  const pay = (quote: string, extra = {}) => fact(quote.replace(' me ', ' '), '200', 'Anna', 'income', 'today',
    { quote, currency: 'EUR', ...extra })
  const setup = async (approve = true) => {
    const x = trial(t)
    await x.send(20, anna, [pay(anna)])
    if (approve) x.accept()
    return x
  }
  const decision = (confirmation: string) => ({ type: 'statement', confirmation })
  for (const edit of ['Anna paid 250 EUR', 'Hanna paid 200 USD', 'dismiss', 'correct', 'forget']) {
    const { memory, send } = await setup(edit === 'correct' || edit === 'forget')
    await send(20, second, [pay(second)])
    const original = memory.facts()[0]!
    if (edit === 'forget') {
      memory.forget(original.id)
      check(edit, !memory.facts().length && !memory.suggestions().length)
      continue
    }
    if (edit === 'correct') {
      const q = 'the first from Anna was 250 EUR'
      await send(20, 'Sorry, ' + q, [pay(q, { when: '', amount: '250', action: 'change', replaces: original.id })],
        { type: 'correction', confirmation: 'unclear' })
      await send(20, 'And the other one is new', [], decision('new'))
    } else {
      const first = memory.suggestions().find(s => s.status === 'pending')!
      if (edit === 'dismiss') memory.decide(first.id, 'reject')
      else memory.decide(first.id, 'accept', '2027-05-20: ' + edit)
      const pending = memory.suggestions().find(s => s.status === 'unclear')
      if (pending) memory.decide(pending.id, 'accept')
    }
    const rows = memory.facts()
    check(edit, rows.length === (edit === 'dismiss' ? 1 : 2) && rows.some(f => f.person === 'Anna' &&
      f.text.includes('another') && f.currency === 'EUR' && f.amount === '20000' && localDay(f.validFrom) === '2027-05-20'), rows)
  }
  for (const answer of ['same', 'new']) for (const yesterday of [true, false]) {
    const { memory, send } = await setup()
    const q = yesterday ? second.replace('today', 'yesterday') : second
    await send(yesterday ? 21 : 20, q, [pay(q, { when: yesterday ? 'yesterday' : 'today' })])
    const reply = 'The 200 EUR from Anna is ' + (answer === 'new' ? 'a new one' : 'the same one')
    await send(21, reply, [pay(reply, { when: '' })], decision(answer))
    check(q + answer, memory.facts().length === (answer === 'new' ? 2 : 1) &&
      memory.facts().every(f => localDay(f.validFrom) === '2027-05-20'), memory.facts())
  }
  for (const mode of ['now', 'echo', 'later', 'other', 'repeat', 'vague', 'open', 'twice', 'reverse']) {
    const { send, memory } = await setup()
    const open = ['open', 'twice', 'reverse'].includes(mode)
    const q = open ? second : anna
    await send(20, q, [pay(q)])
    if (mode === 'later') await send(20, 'What is the weather?')
    if (mode === 'reverse') await send(20, 'Same', [], decision('same'))
    if (mode === 'twice') await send(20, 'New one', [], decision('new'))
    const text = 'The second 200 EUR from Anna on 20 May was another payment'
    if (mode === 'other' || mode === 'repeat') {
      await send(21, text, [pay(text, { when: 'on 20 May', action: mode === 'repeat' ? 'repeat' : 'add',
        replaces: mode === 'repeat' ? '1' : '' })], {}, 'OK', 'other')
    } else if (mode === 'open' || mode === 'vague') {
      await send(21, mode === 'open' ? "Anna's was a new one" : "No, it's another one", [], { type: 'statement' }, 'OK', 'other')
    } else if (mode === 'later' || mode === 'echo') {
      const a = mode === 'later' ? 'No, the 200 EUR from Anna today was another one' : 'No, the 200 EUR from Anna is another one'
      await send(20, a, [pay(a, { when: mode === 'later' ? 'today' : '' })], mode === 'later' ? {} : decision('new'))
    } else await send(20, "No, it's another one", [], decision('new'))
    check(mode, memory.facts().length === (['now', 'echo', 'twice', 'reverse'].includes(mode) ? 2 : 1) &&
      memory.suggestions().some(s => s.status === 'unclear') === ['open', 'other', 'later'].includes(mode), memory.suggestions())
  }
  for (const mode of ['correct', 'extra', 'bad IDs', 'echo']) {
    const { send, memory, accept } = trial(t)
    const names = ['Anna', 'Ben', 'Cara']
    const rows = (items: string[]) => items.map((q, i) => pay(q, { person: names[i], amount: String(200 + i * 100) }))
    const first = names.map((name, i) => name + ' paid me ' + (200 + i * 100) + ' EUR today')
    await send(20, first.join(' and '), rows(first))
    accept()
    const next = first.map(s => s.replace('me ', 'me another '))
    await send(20, next.join(' and '), rows(next))
    const conf = (...answers: string[]) => ({ type: 'statement',
      confirmations: answers.map((decision, i) => ({ id: String(i + 1), decision })) })
    if (mode === 'correct') {
      const q = 'Cara was the same but 450 EUR'
      await send(20, 'Anna is new, Ben is the same, ' + q, k => [pay(q, { when: '', person: 'Cara', amount: '450',
        action: 'change', replaces: k.find(f => f.person === 'Cara')?.id })], { ...conf('new', 'same', 'same'), type: 'correction' })
      check(mode, memory.facts().length === 4 && memory.facts().some(f => f.amount === '45000'))
    } else if (mode === 'extra') {
      const q = 'Dan paid me 50 EUR today'
      await send(20, 'Anna is new, Ben is the same, and ' + q, [pay(q, { amount: '50', person: 'Dan' })],
        conf('new', 'same', 'unclear'))
      check(mode, memory.facts().length === 5 && memory.suggestions().some(s => s.status === 'unclear' && s.afterText.includes('Cara')))
    } else if (mode === 'echo') {
      const echoes = ['200 EUR from Anna', '300 EUR from Ben', '400 EUR from Cara']
      await send(20, 'All new: ' + echoes.join(', '), rows(echoes).map(f => ({ ...f, when: '' })), conf('new', 'new', 'new'))
      check(mode, memory.facts().length === 6 && memory.suggestions().every(s => s.status === 'pending'))
    } else {
      await send(20, 'hm', [], { type: 'statement', confirmations: [{ id: '1', decision: 'new' },
        { id: '1', decision: 'same' }, { id: '9', decision: 'new' }] })
      check(mode, memory.facts().length === 3 && memory.suggestions().filter(s => s.status === 'unclear').length === 3)
    }
  }
  for (const type of ['statement', 'correction']) {
    const { memory, send } = await setup()
    const q = "Anna's 200 EUR was for the logo"
    await send(21, q, [pay(q, { text: 'Anna paid 200 EUR for the logo', action: 'change', when: '', replaces: '1' })], { type })
    const [row] = memory.facts()
    check(type, memory.facts().length === 1 && row?.text.includes('logo') === true && localDay(row.validFrom) === '2027-05-20' &&
      memory.suggestions()[0]?.action === 'change', row)
  }
  const { memory, send } = await setup()
  const msg = 'Anna paid me 200 USD this time, not EUR'
  await send('2027-06-10', msg, [pay(msg, { when: '', currency: 'USD' })])
  check('new currency', memory.facts().map(f => localDay(f.validFrom) + f.currency).join() === '2027-06-10USD,2027-05-20EUR')
})

replay('review sale amounts and tentative notes', 38, async (t, check) => {
  const nike = 'Nike might pay me 2000 EUR for a reel'
  const tentative = fact('Nike offers 2000 EUR for a reel', '2000', 'Nike', 'tentative', '', { quote: nike, currency: 'EUR' })
  const ben = 'Ben paid me 300 EUR today'
  const income = (q: string, value = '300') => fact(q, value, 'Ben', 'income', 'today', { currency: 'EUR' })
  for (const mode of ['unconfirmed', 'amount', 'missing', 'joint', 'change', 'event joint', 'event', 'statement', 'mixed', 'week']) {
    const { memory, send, accept } = trial(t)
    const note = mode.startsWith('event') ? fact(nike, '', 'Nike', 'event', '', { action: 'keep' }) : tentative
    if (mode === 'change') {
      await send(20, ben, [income(ben)])
      accept()
      const q = 'Ben has not paid the 300 EUR yet'
      await send(20, 'Actually ' + q + ', maybe next week', [fact(q, '300', 'Ben', 'tentative', '',
        { action: 'change', replaces: '1' })], { type: 'correction' })
      check(mode, memory.facts().filter(f => f.flow).length === 1 && memory.facts().some(f => !f.flow && f.text === q))
      continue
    }
    const joint = mode.endsWith('joint')
    await send(20, joint ? ben + ' and ' + nike : mode === 'unconfirmed' ? nike + ', not confirmed yet' : nike,
      joint ? [income(ben), note] : [note], { type: mode === 'mixed' ? 'mixed' : 'statement', summary: 'Nike may pay 2000 EUR.' })
    const remembered = memory.facts().some(f => f.kind === 'event' && f.text === nike && !f.flow && !f.amount)
    if (mode === 'missing' || mode === 'amount') {
      const q = mode === 'missing' ? 'Nike paid today' : 'Nike paid me the 2000 EUR today'
      const result = await send('2027-06-01', q, [fact('Nike paid 2000 EUR', '2000', 'Nike', 'income', 'today', { quote: q })])
      check(mode, remembered && (mode === 'missing' ? result.answer.includes('How much') && !memory.suggestions().length :
        memory.facts().filter(f => f.amount === '200000').length === 1), result)
    } else {
      process.env.ALRAI_NOW = '2027-05-28T09:00'
      const recall = memory.recall('What did Nike offer me?')
      check(mode, remembered && memory.suggestions().length === Number(joint) &&
        memory.facts().filter(f => f.flow).every(f => f.amount === '30000' && !f.text.includes('Nike')) &&
        recall.facts.some(f => f.text === nike), recall.facts)
    }
  }
  const mugs = 'Sold 3 mugs at 12 EUR each to Ben today'
  const sold = (q: string, unit_price = '12', quantity = '3', total = '') =>
    fact(q, '', 'Ben', 'sale', q.includes('today') ? 'today' : '', { quantity, unit_price, total, currency: 'EUR' })
  // A package and a per-item sale may have the same count and amount.
  // Mark the member's final amount separately in these scripted labels.
  for (const [q, value, quote = q, amount = '12', count = '3', total] of [
    [mugs + ', 36 EUR total', '3600', undefined, '', '3', '36'],
    ['Ben took 5 sessions for 400 EUR per package', '40000', undefined, '400', '5', '400'],
    ['Sold 12 mugs at 2 EUR each to Ben today', '2400', undefined, '2', '12'],
    [mugs.replace('each', 'per mug'), '3600'], [mugs, '3600'], [mugs + ', 36 EUR total', '3600'], [mugs + ', he paid 30 EUR total', '3000', undefined, '12', '3', '30'],
    [mugs + '. He paid 30 EUR in the end.', '3000', mugs, '12', '3', '30'], [mugs + ', but he only gave me 30', '3000', mugs, '12', '3', '30'],
    [mugs + ' with 10% off', ''], [mugs + ' with 10% off', '', mugs], [mugs + ', one was free', '', undefined, ''],
    ['Sold 3 mugs for 12 EUR to Ben today', '1200', undefined, '12', '3', '12'], [mugs.replace('3', '2 of the 3'), '', undefined, '', '2'],
    [mugs.replace('3', 'three'), '3600'], [mugs.replace('12', '12.50'), '3750', undefined, '12.50'],
    [mugs.replace('12', '12,50'), '3750', undefined, '12.50'],
    ['Ben took the 5-session package at 400 EUR today', '40000', undefined, '400', '5', '400'],
    ['Ben took the package of 5 sessions for 400 EUR today', '40000', undefined, '400', '5', '400'],
    ['Sold 1.000 stickers at 2 EUR each to Ben today', '200000', undefined, '2', '1000']
  ] as const) {
    const { memory, send } = trial(t)
    const r = await send(20, q, [sold(quote, total ? '' : amount, count, total)])
    const rows = memory.facts()
    check(q + quote, value ? rows.length === 1 && rows[0]?.kind === 'payment' && rows[0]?.amount === value :
      !rows.length && r.answer.includes('?'), [r.answer, rows])
  }
  const future = 'Ben booked 3 sessions at 100 EUR each, he pays on Friday'
  const uncertain = trial(t)
  const ambiguous = await uncertain.send(20, future, [sold(future, '100', '3')])
  check('unverified weekday on a later payment clause', !uncertain.memory.facts().some(f => f.flow) && ambiguous.answer.includes('?'))
  const booking = trial(t)
  await booking.send(20, future, [fact(future, '100', 'Ben', 'tentative', 'Friday', { quantity: '3' })])
  check('unconfirmed booking', booking.memory.facts().every(f => !f.flow))
  const split = trial(t)
  const paid = 'He paid 30 EUR today'
  await split.send(20, mugs + '. ' + paid + '.', [sold(mugs), income(paid, '30')])
  check('sale and payment together', split.memory.facts().map(f => f.amount).join() === '3000')
  for (const mode of ['correction', 'today', 'later']) {
    const { send, memory, accept } = trial(t)
    await send(20, mugs, [sold(mugs)])
    accept()
    if (mode === 'correction') {
      const q = 'Ben only paid 30 EUR for the mugs'
      await send(20, q, [{ ...income(q, '30'), when: '', action: 'change', replaces: '1' }], { type: 'correction' })
      check(mode, memory.facts().map(f => f.amount).join() === '3000' && memory.suggestions()[0]?.action === 'change')
    } else {
      const q = mode === 'later' ? 'Ben paid me the 36 EUR for the mugs today' : 'Ben paid me 36 EUR today'
      const reply = await send(mode === 'later' ? 24 : 20, q, [income(q, '36')])
      check(mode, memory.facts().length === 1 && memory.suggestions()[0]?.status === 'unclear' && reply.answer.includes('same €36'), reply)
    }
  }
  const discount = trial(t)
  const discounted = 'Ben paid me 36 EUR today with 10% off'
  await discount.send(20, discounted, [income(discounted, '36')])
  check('discount', discount.memory.facts()[0]?.kind === 'payment' && discount.memory.facts()[0]?.amount === '3600')
  const long = trial(t)
  const dan = 'Dan paid me 50 EUR today'
  await long.send(20, 'Anna is happy, Ben is late, and ' + dan, [fact(dan, '50', 'Dan', 'income', 'today')])
  check('only the selected fact', long.memory.facts().map(f => f.person).join() === 'Dan' && !long.memory.facts()[0]?.text.includes('Anna'))
})

replay('review trace after an unlinked payment question', 1, async (t, check) => {
  const prior = process.env.ALRAI_TRACE
  t.after(() => {
    if (prior === undefined) delete process.env.ALRAI_TRACE
    else process.env.ALRAI_TRACE = prior
  })
  const { home, memory, send, accept } = trial(t)
  process.env.ALRAI_TRACE = '1'
  await send(20, 'Ben paid 300 EUR today', [fact('Ben paid 300 EUR today', '300', 'Ben', 'income', 'today')])
  accept()
  const z = (amount: string, extra = {}) => fact('Zora paid ' + amount + ' EUR', amount, 'Zora', 'income', 'today', extra)
  await send(20, 'Zora paid 777 EUR today', [z('777')])
  memory.decide(memory.suggestions()[0]!.id, 'accept', '2027-05-20: Zora paid 778 EUR')
  await send(20, 'Zora paid 778 EUR today', [z('778')])
  const another = 'Zora paid another 778 EUR today'
  await send(20, another, [z('778', { quote: another, text: another })], { confirmation: 'unclear' })
  memory.decide(memory.suggestions()[0]!.id, 'reject')
  await send(20, 'Sorry, Zora paid 779 EUR', k => [z('779', { action: 'change', when: '',
    replaces: k.find(f => f.person === 'Zora')?.id })], { type: 'correction' })
  await send(20, 'What did I receive?', [], { operation: 'recall' }, marker('INCOME', '', 'all'))
  await send(20, 'What did Zora pay?', [], { operation: 'income', scope: 'party', subject: 'Zora' })
  await send(20, 'Zora paid 779 EUR, right?', [z('779', { when: '', action: 'repeat' })], { type: 'question' })
  await send(20, 'What did Ben pay?', [], {}, marker('INCOME', 'Ben', 'party'))
  const trace = () => readFileSync(join(home, 'memory', 'trace.jsonl'), 'utf8')
  const before = trace()
  const forgotten = memory.facts(true).filter(f => f.person === 'Zora')
  for (const f of forgotten) memory.forget(f.id)
  const after = trace()
  check('unlinked question erased', forgotten.length === 2 && before.includes('"amount":"779"') &&
    !/"77[789](00)?"/.test(after) && forgotten.every(f => !after.includes(f.id)) && after.includes('"30000"'), after)
})

replay('payment labels against stored fields', 16, async (t, check) => {
  const payer = 'Omar'
  const first = 'Omar paid 180 EUR today'
  for (const [action, quote, amount, unit, expected] of [
    ['new', 'Omar paid 180 USD this time, not EUR', '180', 'USD', 'new'],
    ['new', 'Omar paid 150 EUR', '150', 'EUR', 'new'],
    ['same', 'Yes, the same 180 EUR from Omar', '180', 'EUR', 'same'],
    ['correction', 'Omar actually paid 170 EUR', '170', 'EUR', '170'],
    ['detail', 'That was for the logo', '', '', 'logo'],
    ['detail', 'Omar’s 180 EUR was for the logo', '180', 'EUR', 'logo'],
    ['detail', 'Omar paid 150 EUR', '150', 'EUR', 'new'],
    ['sale-then-payment', 'Omar paid the 180 EUR today', '180', 'EUR', 'ask']
  ] as const) {
    const { memory, send, accept } = trial(t)
    await send(17, first, [fact(first, '180', payer, 'income', 'today', { action: 'new' })])
    accept()
    const result = await send(21, quote, [fact(quote, amount, payer, 'income', quote.includes('today') ? 'today' : '',
      { action, currency: unit, replaces: '1' })])
    const rows = memory.facts()
    const row = rows[0]!
    const original = rows.some(f => f.amount === '18000' && f.currency === 'EUR' && localDay(f.validFrom) === '2027-05-17')
    check(action + ' ' + quote, expected === 'new' ? original && rows.length === 2 && localDay(row.validFrom) === '2027-05-21' :
      rows.length === 1 && (expected === '170' ? row.amount === '17000' && localDay(row.validFrom) === '2027-05-17' :
        original && (expected === 'ask' ? memory.suggestions()[0]?.status === 'unclear' :
          expected === 'logo' ? row.text.includes('logo') : result.answer.includes('counted once'))), [result.answer, rows])
  }
  for (const mode of ['new', 'sale-then-payment', 'no name', 'other item']) {
    const { memory, send } = trial(t)
    const source = 'Sold 3 mugs at 12 EUR each to Omar today'
    const next = mode === 'other item' ? 'Omar paid 30 EUR for the poster today' : 'He paid 30 EUR today'
    await send(17, source + '. ' + next, [{ ...sale(source, '12', payer, 'today', '3'), action: 'new' },
      fact(next, '30', mode === 'no name' ? '' : payer, 'income', 'today',
        { currency: 'EUR', action: mode === 'sale-then-payment' ? mode : 'new' })])
    const rows = memory.facts()
    check('settled in the same message ' + mode, rows.every(f => f.person === payer) &&
      rows.map(f => f.amount).sort().join() === (mode === 'other item' ? '3000,3600' : '3000'), rows)
  }
  for (const choice of ['new', 'same']) {
    const { memory, send, accept } = trial(t)
    const source = 'Sold 3 mugs at 12 EUR each to Omar today'
    const next = 'Omar paid me 36 EUR for the mugs today'
    await send(17, source, [sale(source, '12', payer, 'today', '3')])
    accept()
    const labels = [fact(next, '36', payer, 'income', 'today', { action: 'sale-then-payment', replaces: '1' })]
    await send(21, next, labels)
    await send(21, next, labels)
    check('ask only once ' + choice, memory.suggestions().filter(s => s.status === 'unclear').length === 1)
    await send(22, choice, [], { type: 'statement', confirmation: choice })
    check('answer ' + choice, memory.facts().map(f => localDay(f.validFrom)).sort().join() ===
      (choice === 'new' ? '2027-05-17,2027-05-21' : '2027-05-17'))
  }
})

// Block 9. Numbers in the case labels are trace.jsonl rows. Retain the
// recorded operation, kind, action, picks, amounts and verbatim spans.
// Map paths and prose come from the notebook and approved lines. The old
// trace did not record quantity, so exercise both supplied and absent.
replay('shop orders and discounted receipts', 26, async (t, check) => {
  const cases = [
    [31, 23, 'sold 3 glosses yesterday at 180 each, 540 MXN', 'yesterday', '180', '3', '54000', '22', '180'],
    [35, 23, 'payment received: 3 lip glosses at 180 MXN each, 540 MXN total, on 2027-07-22', '2027-07-22', '180', '3', '54000', '22', '180'],
    [63, 28, 'sold 12 glosses at 180, 2,160, today', 'today', '180', '12', '216000', '28'],
    [68, 28, 'I sold 12 lip glosses today at 180 MXN each, total 2,160 MXN', '', '180', '12', '216000', '28'],
    [69, 29, 'sold 8 glosses at 180 but I gave 10% off, 1,296', '', '1296', '8', '129600', '29', '180'],
    [74, 30, 'sold 12 glosses at 180 again, 2,160, today', 'today', '2160', '12', '216000', '30']
  ] as const
  const july = (day: number) => '2027-07-' + day
  for (const supplied of ['absent', 'legacy', 'explicit']) {
    const { memory, page, send, accept } = trial(t)
    page('business/lip-gloss/prices', 'Lip gloss prices. lip gloss 180 MXN per tube.')
    page('finance/income', 'Income: brand deals, UGC, affiliate payouts, lip gloss sales.')
    for (const [id, day, q, when, amount, quantity, total, earned, price = ''] of cases) {
      // The second wording for a day is an independent retry on the old empty store.
      if (id === 35 || id === 68) {
        const first = memory.facts().find(f => f.amount === total)
        if (first) memory.forget(first.id)
      }
      const result = await send(july(day), q, [fact(q, amount, '', 'sale', when, { price, currency: 'MXN',
        quantity: supplied === 'absent' ? '' : quantity,
        ...(supplied === 'explicit' && { amount: '', unit_price: '', total: total.slice(0, -2) }) })], { language: 'en', operation: id === 68 ? 'income' : 'remember', scope: 'topic' })
      const card = memory.suggestions()[0]
      const row = memory.facts().find(f => f.id === card?.fact)
      // An old unit amount and count cannot authorize a different payment.
      if (supplied === 'legacy' && amount + '00' !== total) {
        check(id + ' ambiguous', !card && !memory.facts().some(f => f.turn === memory.recent('work').at(-1)?.id) &&
          result.answer.includes('How much was it in total?'), result)
        continue
      }
      check(id + ' count ' + supplied, !result.answer.includes('?') && card?.status === 'pending' &&
        row?.kind === 'payment' && row.amount === total && row.currency === 'MXN' &&
        localDay(row.validFrom) === '2027-07-' + earned, [result.answer, row])
      accept()
    }
    if (supplied !== 'explicit') continue
    // Also replay the whole sequence now that the first report can
    // succeed. A rephrased retry must not create another sale.
    const all = trial(t)
    all.page('business/lip-gloss/prices', 'Lip gloss prices. lip gloss 180 MXN per tube.')
    for (const [id, day, q, when, , quantity, total] of cases) {
      await all.send(july(day), q, [fact(q, '', '', 'sale', when, { total: total.slice(0, -2), unit_price: '', currency: 'MXN', quantity })],
        { language: 'en', operation: id === 68 ? 'income' : 'remember', scope: 'topic' })
      if (id === 35 || id === 68) {
        const card = all.memory.suggestions()[0]
        check('retry ' + id, card?.status === 'unclear', card)
        if (card) all.memory.decide(card.id, 'reject')
      } else all.accept()
    }
    check('four orders', all.memory.facts().map(f => f.amount).sort().join() === '129600,216000,216000,54000', all.memory.facts())
    for (const [id, q, subject, expected] of [
      [36, 'list the lip gloss sales', 'lip gloss', ['540', '1,296', '2,160']],
      [93, 'What did the sale of 3 lip glosses come to and what day was it', '3 lip glosses', ['2027-07-22', 'MXN 540']],
      [96, 'how many glosses did I sell with the 10% off and what did I get for them?', '', ['8', '10%', 'MXN 1,296']],
      [97, 'what did I make from the 12 glosses on 2027-07-28?', '12 glosses', ['2027-07-28', 'MXN 2,160']],
      [100, 'How much did I make in July?', '', ['2027-07-22', '1,296', '2027-07-28', '2027-07-30', 'Money']]
    ] as const) {
      const result = await send('2027-08-02', q, [], { operation: id === 36 ? 'recall' : 'income', scope: 'topic',
        subject, language: 'en', request: q, period: id === 97 ? july(28) : id === 100 ? 'July' : '' }, k =>
        marker('INCOME', subject, id === 100 ? 'all' : 'topic', { language: 'en', total: id === 100,
          period: id === 97 ? july(28) : '', matches: id === 96 ? [k.find(f => f.text.includes('10%'))?.id] : [] }), 'exam')
      check('lookup ' + id, includes(...expected)(result.answer) && !/sold |payment received:|I gave/i.test(result.answer) &&
        (id !== 93 || !result.answer.includes('2,160')), result)
    }
  }
})

replay('accepted card privacy and team handover', 8, async (t, check) => {
  const line = 'I drink oat milk in my coffee every morning before I film'
  for (const mode of ['original', 'edited', 'ambiguous']) {
    const { memory, page, send, home, accept } = trial(t)
    page('schedule', 'My weekly schedule.\n')
    await send('2027-07-20', line, [fact(line + '.', '', '', 'preference', '', { quote: line, about: 'map:schedule' })])
    accept()
    const previous = readPage(home, 'map:schedule')!.text
    if (mode === 'edited') page('schedule', previous.replace('oat milk', 'almond milk'))
    if (mode === 'ambiguous') page('schedule', previous + line + '.\n')
    const notice = memory.forget(memory.facts()[0]!.id)
    const text = readPage(home, 'map:schedule')!.text
    check('109 ' + mode, mode === 'original' ? text === 'My weekly schedule.\n' && notice.includes('Also removed from Schedule.') :
      notice.includes('Kept') && notice.includes('Schedule') && text === (mode === 'edited' ?
        previous.replace('oat milk', 'almond milk') : previous + line + '.\n'), [notice, text])
    if (mode === 'original') {
      const prompts: string[] = []
      await chat(memory, 'What do I drink in the morning?', 'work', { async complete(task, prompt) {
        prompts.push(prompt)
        return task === 'chat' ? 'I don’t know.' : JSON.stringify({ type: 'question', operation: 'recall', facts: [] })
      } })
      check('109 both prompts and summaries', prompts.length === 2 && !/oat milk/i.test(JSON.stringify([prompts, memory.episodes()])) &&
        JSON.stringify(memory.recent('work')).includes('oat milk'))
    }
  }
  const { page, send, memory, home, accept } = trial(t)
  const old = 'Carlos Ruiz, my manager. He negotiates my brand deals.'
  const accountant = 'Carlos Méndez, my accountant. Taxes and books.'
  page('team', 'People I work with.')
  page('team/carlos-ruiz', old)
  page('team/carlos-mendez', accountant)
  const manager = 'Carlos Ruiz is my manager, he does the deal negotiations.'
  const books = 'Carlos Méndez is my accountant, he does my books.'
  const team = (text: string, quote: string, name: string, role: string, action: string, replaces = '') =>
    fact(text, '', name, 'person', '', { key: 'role', about: name === 'Carlos Méndez' ? 'map:team/carlos-mendez' :
      'map:team/carlos-ruiz', action, replaces, quote, role })
  await send('2027-07-19', manager + ' ' + books, [
    team(old, manager, 'Carlos Ruiz', 'manager', 'keep'), team(accountant, books, 'Carlos Méndez', 'accountant', 'keep')
  ], { type: 'statement', operation: 'remember', scope: 'all', language: 'en' })
  const left = 'Carlos Ruiz is out as my manager.'
  const next = 'Sofía Ibarra handles my brand deals from now on'
  await send('2027-07-28', left + ' ' + next, k => [
    team('Carlos Ruiz is no longer my manager.', left, 'Carlos Ruiz', 'manager', 'change', k.find(f => f.person === 'Carlos Ruiz')?.id),
    team(next + '.', next, 'Sofía Ibarra', '', 'add')
  ], { type: 'mixed', operation: 'remember', subject: 'Sofía Ibarra', scope: 'party', language: 'en', request: next })
  check('64 departing holder', memory.suggestions().some(s => s.action === 'change' && s.beforeText === old), memory.suggestions())
  check('64 successor', memory.suggestions().some(s => s.afterText.includes('Sofía Ibarra')), memory.suggestions())
  accept()
  const context = memory.recall('who negotiates my brand deals now?')
  check('110', context.facts.some(f => f.person === 'Sofía Ibarra') && !JSON.stringify(context).includes('He negotiates') &&
    !readPage(home, 'map:team/carlos-ruiz')?.text.includes('He negotiates'), context)
  check('111 other Carlos', readPage(home, 'map:team/carlos-mendez')?.text === accountant)
})

replay('shop payments, contacts and price terms', 22, async (t, check) => {
  const { page, send, memory, accept } = trial(t)
  const day = (n: number) => '2027-07-' + n
  const payer = 'Viernes Studio'
  const income = (q: string, subject = payer) => ({ type: 'question', operation: 'income', request: q,
    scope: 'party', language: 'en', subject })
  const raw = 'viernes studio paid me 4,500 USD for the reel today'
  const phone = 'bought a new phone today, 16,000 MXN, finally'
  await send(day(20), phone, [fact(phone, '16000', '', 'expense', 'today', { currency: 'MXN' })])
  await send(day(20), raw, [fact(raw, '4500', payer, 'income', '', { currency: 'USD' })],
    { type: 'statement', scope: 'party', language: 'en', subject: payer.toLowerCase() })
  accept()
  const fix = 'that 4,500 from Viernes Studio was pesos, not dollars'
  const again = 'change the Viernes Studio payment on 2027-07-20 to 4,500 MXN, it was pesos'
  for (const [q, action, when] of [[fix, 'change', ''], [again, 'repeat', day(20)]] as const) {
    await send(day(24), q, k => [fact(q, '4500', payer, 'income', when, { action, currency: 'MXN',
      replaces: k.find(f => f.person === payer)?.id })],
    { ...income(q), type: 'correction', request: q === fix ? '' : q, period: when })
    const rows = memory.facts().filter(f => f.person === payer)
    check(q === fix ? '40' : '44', rows.length === 1 && rows[0]?.currency === 'MXN' && localDay(rows[0].validFrom) === day(20) &&
      !/dollars|pesos|USD|change the/i.test(rows[0].text) && (q === fix ? memory.suggestions()[0]?.action === 'change' :
        !memory.suggestions().length), [rows, memory.suggestions()])
    accept()
    const question = 'list the payments from Viernes Studio'
    const list = await send(day(24), question, [], { ...income(question), type: 'request', operation: 'recall' },
      k => marker('INCOME', payer, 'party', { matches: k.filter(f => f.person === payer).map(f => f.id) }))
    check(q === fix ? '43' : '45/47', list.answer.match(/4,500/g)?.length === 1 &&
      list.answer.includes('MXN') && !/pesos|dollars|\$/.test(list.answer), list)
  }
  const exam = 'how much did Viernes Studio pay me and in what currency?'
  both(check, '86', await send('2027-08-02', exam, [], income(exam), marker('INCOME', payer, 'party'), 'exam'),
    text => text.includes('MXN 4,500') && !text.includes('$'))
  const rosa = 'Casa Rosa Shop'
  const offer = 'Casa Luz might do a brand deal with me, maybe 1,200 USD, Carlos Ruiz said maybe, nothing confirmed'
  await send(day(24), offer, [fact(offer, '1200', 'Casa Luz', 'tentative', '', { currency: 'USD' })],
    { type: 'statement', operation: 'remember', scope: 'topic', subject: 'brand deal' })
  const paid = 'me depositaron 1,200 MXN de Casa Rosa Shop'
  await send(day(28), 'hace dos días ' + paid, [fact(paid, '1200', rosa, 'income', 'hace dos días', { currency: 'MXN' })],
    { type: 'statement', operation: 'income', scope: 'party', subject: rosa, language: 'es' })
  const more = 'Casa Rosa Shop paid me 500 MXN for the UGC yesterday'
  const thanks = 'thanks Diego for the shoot!'
  await send(day(30), thanks + ' also ' + more, [
    fact('Diego is the videographer.', '', 'Diego', 'detail', '', { quote: thanks, action: 'keep' }),
    fact(more, '500', rosa, 'income', 'yesterday', { currency: 'MXN' })
  ], { type: 'mixed', operation: 'income', scope: 'party', subject: rosa, period: 'yesterday' }, '[DRAFT]OK')
  accept()
  const ask = 'Did Casa Luz pay me?'
  both(check, '91', await send('2027-08-02', ask, [], income(ask, 'Casa Luz'), marker('INCOME', 'Casa Luz', 'party'), 'exam'),
    s => !/Rosa|1,200|500/.test(s) && /matching|confirm/.test(s))
  const spanish = '¿Cuánto me pagó Casa Rosa Shop y qué día fue?'
  both(check, '95', await send('2027-08-02', spanish, [], { ...income(spanish, rosa), language: 'es' },
    k => marker('INCOME', rosa, 'party', { language: 'es', matches: k.filter(f => f.person === rosa).map(f => f.id) }), 'exam'),
    includes('Pagos', '1,200', '500', day(26), day(29), rosa))
  const first = trial(t)
  const morning = 'Abril Torres paid me 300 for the UGC video, it arrived this morning'
  const client = 'Abril Torres'
  const r = await first.send(day(21), morning, [fact(morning, '300', client, 'income', 'this morning')],
    { ...income('', client), type: 'statement' })
  check('15', !r.answer.includes('?') && first.memory.suggestions()[0]?.afterText.startsWith(day(21)) === true, r)
  first.accept()
  const second = 'finally got the 300 from Abril for the video, the UGC one'
  await first.send(day(21), second, [fact(second, '300', '', 'income', '', { action: 'repeat' })],
    { ...income('', ''), type: 'statement' })
  const lookup = 'list the payments from Abril Torres'
  const a = await first.send(day(21), lookup, [], { ...income(lookup, client), operation: 'recall', type: 'request' },
    marker('INCOME', client, 'party'))
  check('16/18', a.answer.match(/300/g)?.length === 1 && a.answer.includes(day(21)) && first.memory.facts().length === 1, [a, first.memory.facts()])
  const who = 'Abril Torres here is my UGC client, the person not the month.'
  const receipt = 'She paid me 300 for the UGC video this morning'
  const firstId = first.memory.facts()[0]!.id
  await first.send(day(21), who + ' ' + receipt, [fact('Abril Torres is my UGC client.', '', client, 'person', '',
    { quote: who, about: 'map:team/crew' }), fact(receipt, '300', client, 'income', 'this morning',
    { action: 'repeat', replaces: firstId })], { ...income('', client), type: 'mixed', matches: [firstId] })
  check('19', first.memory.facts().filter(f => f.flow).length === 1 && first.memory.suggestions().length === 1, first.memory.facts())
  first.accept()
  const explicit = 'payment received: Abril Torres, 300 USD, UGC video, on 2027-07-21'
  await first.send(day(21), explicit, [fact(explicit, '300', client, 'income', day(21),
    { currency: 'USD', action: 'change', replaces: firstId })], { ...income('', client), type: 'statement' })
  check('21 no double count', first.memory.facts().filter(f => f.flow).length === 1 &&
    first.memory.suggestions().some(s => s.afterText.includes('USD')), first.memory.suggestions())
  const affiliation = trial(t)
  const topic = 'affiliate payout'
  const deferred = 'affiliate payout came in today'
  const full = "affiliate payout came in today, I'll check the amount later"
  const later = 'payment received: affiliate payout, 2027-07-22, amount to confirm later'
  for (const [id, q, quote, when] of [[24, full, deferred, 'today'], [29, later, later, day(22)]] as const) {
    await affiliation.send(day(22), q, [fact(quote, '', '', 'tentative', when, { action: 'keep' })],
      { type: 'statement', operation: 'income', scope: 'topic', subject: topic })
    if (id === 24) {
      const q = 'list the affiliate payouts'
      const pending = await affiliation.send(day(22), q, [], { type: 'request', operation: 'recall',
        request: q, scope: 'topic', subject: 'affiliate payouts', language: 'en' }, marker('INCOME', 'affiliate payouts'))
      both(check, '28', pending, includes('confirmed amount'))
    }
    check(String(id), affiliation.memory.facts().some(f => f.text.includes(topic) && !f.amount) &&
      !affiliation.memory.suggestions().length)
  }
  const amount = 'it was 642 USD, the one from thursday'
  const laterReply = await affiliation.send(day(25), 'checked the affiliate payout: ' + amount,
    [fact(amount, '642', '', 'income', '', { currency: 'USD', text: 'checked the affiliate payout: ' + amount })],
    { type: 'statement', operation: 'income', scope: 'topic', subject: topic })
  const card = affiliation.memory.suggestions()[0]
  check('49', card?.afterText.startsWith(day(22)) === true && !/checked|the one/.test(card.afterText), [card, laterReply])
  affiliation.accept()
  const query = 'list the affiliate payouts'
  const affiliateList = await affiliation.send(day(25), query, [], { type: 'request', operation: 'recall',
    request: query, scope: 'topic', subject: 'affiliate payouts', language: 'en', matches: ['1'] },
    k => marker('INCOME', 'affiliate payouts', 'topic', { matches: [k.find(f => f.text.includes('642'))?.id] }))
  both(check, '53', affiliateList, includes('affiliate payouts', '642', day(22)))
  const all = await affiliation.send('2027-08-02', 'How much did I make in July?', [], { operation: 'income', period: 'July' },
    marker('INCOME', '', 'all', { total: true }))
  check('100/101', all.answer.includes('642') && !/checked|the one/.test(all.answer), all)
  const term = 'UGC video: 300 USD, 2 revisions included.'
  page('business/ugc', 'UGC videos. ' + term)
  const price = async (label: string, date: string, q: string) => {
    const reply = await send(date, q, [], { type: 'question', operation: label === '8' ? 'rate' : 'recall', request: q,
      subject: 'UGC video', language: 'en' }, marker('PRICE', 'UGC video', 'topic', { language: 'en' }), 'prices')
    both(check, label, reply, includes('300', '2 revisions included'))
  }
  await price('8', day(19), 'what do I charge for a UGC video this month?')
  const rise = 'from October a UGC video is 350 USD, not 300'
  await send(day(22), 'heads up: ' + rise, [fact(rise, '350', '', 'rate', '', { about: 'map:business/ugc',
    key: 'ugc_video_price', currency: 'USD', valid_from: '2027-10-01' })])
  memory.decide(memory.suggestions()[0]!.id, 'accept', 'UGC video: 350 USD from October 2027; 300 USD until then.')
  await price('62', day(27), "what's my UGC video price now")
  await price('107', '2027-08-02', 'What do I charge for a UGC video in September?')
  const rates = await send('2027-08-02', 'what are all my prices?', [], { operation: 'recall', scope: 'topic', subject: 'prices' },
    marker('PRICE', '', 'all', { language: 'en' }), 'exam')
  check('106', rates.answer.includes('2 revisions included') && !rates.answer.includes('until then'), rates)
  const missed = 'The UGC deadline is Friday'
  const message = await send('2027-08-02', missed, [fact('', '', '', 'detail', '', { quote: missed })])
  check('missing detail is identified', message.answer.includes(missed) && !message.answer.includes('missing part'), message)
})

replay('monthly receipts and open questions', 12, async (t, check) => {
  const dates = ['2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01']
  for (const [label, q, amount, payer, kind] of [
    ['coaching', 'Anna paid me 200 EUR today for coaching', '200', 'Anna', 'income'],
    ['retainer', 'Anna paid me 200 EUR today for the M retainer', '200', 'Anna', 'income'],
    ['rent', 'I paid Anna 200 EUR rent today', '200', 'Anna', 'expense'],
    ['unnamed rent', 'I paid 900 EUR rent today', '900', '', 'expense'],
    ['gym', 'I paid 49 EUR for the gym today', '49', '', 'expense'],
    ['no approvals', 'Anna paid me 200 EUR today for coaching', '200', 'Anna', 'income']
  ] as const) {
    const { memory, send, accept } = trial(t)
    for (const [i, date] of dates.entries()) {
      const text = q.replace(' M ', ' ' + ['January', 'February', 'March', 'April'][i] + ' ')
      await send(date, text, [fact(text, amount, payer, kind, 'today', { currency: 'EUR', action: 'new' })])
      if (label !== 'no approvals' && !memory.openPayments().length) accept()
    }
    const result = await send(2, kind === 'income' ? 'What did I receive this year?' : 'What did I spend this year?',
      [], { operation: 'recall' }, marker(kind.toUpperCase(), '', 'all'), 'exam')
    check(label, !memory.openPayments().length && memory.facts().length === 4 &&
      [result.answer, result.preview].every(includes(...dates)), result)
  }
  const { send, memory, accept } = trial(t)
  const amount = (q: string, when: string, action: string) => fact(q, '200', 'Anna', 'income', when, { currency: 'EUR', action })
  const bulk = ['on 1 March', 'on 1 April', 'on 1 May'].map(when => amount('Anna paid me 200 EUR ' + when, when, 'new'))
  await send(3, bulk.map(f => f.text).join(', '), bulk)
  check('bulk', memory.facts().length === 3 && !memory.openPayments().length)
  accept()
  const next = 'Anna paid me 200 EUR today'
  const reply = await send(4, next, [amount(next, 'today', 'new')])
  check('same month', reply.answer.includes('same €200') && memory.openPayments().length === 1, reply)
  const ask = (name = '', period = '') => send(5, 'What did I receive' + (name && ' from ' + name) + ' ' + period + '?', [],
    { operation: 'recall' }, marker('INCOME', name, name ? 'party' : 'all', { period }), 'another')
  both(check, 'still open', await ask(), text => includes('1 more waiting for your answer', ...dates.slice(1))(text) &&
    !text.includes('2027-05-04'))
  both(check, 'different party', await ask('Ben'), text => !text.includes('waiting'))
  both(check, 'different period', await ask('', 'in April'), text => !text.includes('waiting'))
  await send(5, 'The same payment', [], { confirmation: 'same' })
  both(check, 'resolved', await ask(), text => !text.includes('waiting') && includes(...dates.slice(1))(text))
})

replay('sale units and unrelated figures', 88, async (t, check) => {
  const cases = [
    'I sold 3 mugs for 12 euros each', 'I sold 3 mugs for €12 each', 'I sold 3 mugs for 12€ each',
    'I sold 3 mugs for 12 dollars each', 'I sold 3 mugs for 12 francs each', 'I sold 3 mugs at 12 euros a piece',
    'I sold 3 mugs at 12 EUR per piece', 'I sold 3 mugs at 12 EUR per mug', 'I sold 3 mugs at 12 euros per mug',
    'I sold three mugs, each for 12 EUR', 'I sold 3 mugs, each one 12 EUR', 'Sold 3 mugs @ 12 EUR',
    'Ich habe 3 Tassen für je 12 Euro verkauft', 'Ich habe 3 Tassen für 12 Euro pro Stück verkauft',
    'Ich habe 3 Tassen zu 12 EUR das Stück verkauft', 'Vendí 3 tazas a 12 euros cada una',
    'Vendí 3 tazas a 12 EUR cada una', 'J’ai vendu 3 tasses à 12 euros chacune', 'J’ai vendu 3 tasses à 12 euros pièce',
    'Ho venduto 3 tazze a 12 euro ciascuna', 'Ho venduto 3 tazze a 12 euro l’una', 'Vendi 3 canecas a 12 euros cada'
  ]
  const run = async (q: string, extra: object, expected: string) => {
    const { memory, send } = trial(t)
    const result = await send(20, q, [fact(q, '12', '', 'sale', '', { quantity: '3', currency: 'EUR', ...extra })])
    const [row] = memory.facts()
    check(q, expected ? memory.facts().length === 1 && row?.amount === expected && row.kind === 'payment' &&
      memory.suggestions().length === 1 : !row && !memory.suggestions().length &&
      result.answer.includes('How much was it in total?'), [result.answer, row?.amount])
  }
  const price = { unit_price: '12', total: '', amount: '' }
  for (const q of cases) {
    const currency = q.includes('dollars') ? 'USD' : q.includes('francs') ? 'CHF' : 'EUR'
    await run(q, { currency }, '')
    await run(q, { currency, ...price }, '3600')
  }
  const mugs = 'I sold 3 mugs for 12 EUR each'
  for (const tail of [' plus 5 EUR shipping', ', 5 EUR off', ' to 2 people', ', 7 left', ', they cost me 4 EUR each',
    ', usually 15 EUR', ', Ben took 2', ' at the 2027 fair', ' with a 5 EUR tip', ' and paid 6 EUR for postage',
    ', order 118', ', 30 EUR total']) await run(mugs + tail, {}, '')
  await run(mugs + ' at 10am', {}, '')
  await run(mugs + ', so 36 EUR', {}, '')
  await run(mugs + ', so 36 EUR', { amount: '36' }, '3600')
  await run(mugs + ', so 36 EUR', { amount: '36', quantity: '12' }, '')
  await run(mugs + ', so 36 EUR', { amount: '36', total: '', unit_price: '' }, '3600')
  await run('Ben bought 3 mugs for 36 EUR today', { amount: '36' }, '')
  await run('Ben bought 3 mugs for 36 EUR today', { amount: '', total: '36', unit_price: '' }, '3600')
  await run('I sold a 3-pack for 12 EUR', {}, '')
  await run(mugs, { amount: '36' }, '')
  await run(mugs + ', order 118', { amount: '118' }, '')
  const total = { unit_price: '', total: '30', amount: '' }
  for (const tail of [' to 2 people', ', 7 left', ' plus 5 EUR shipping', ', order 118']) await run(mugs + tail, price, '3600')
  await run('Vendí 3 tazas a 12 euros cada una, quedan 8', price, '3600')
  await run('Each sold for 12 EUR. I sold 3 mugs', price, '3600')
  await run('I sold 3 mugs for 12 EUR', { ...total, total: '12' }, '1200')
  await run('5 sessions for 400 EUR per package', { ...total, total: '400', quantity: '5' }, '40000')
  await run(mugs + ', he paid 30 EUR total', total, '3000')
  await run(mugs + ' and I received 30', { ...total, quote: mugs }, '3000')
  await run(mugs + ' with 10% off, 32.40 EUR total', { ...price, total: '32.40' }, '3240')
  await run(mugs + ' with 10% off, 32.40 EUR total', {}, '')
  await run(mugs + ' with 10% off', price, '')
  await run(mugs + ', 30 EUR total', { ...price, total: '30' }, '')
  await run(mugs, { ...price, quantity: '4' }, '')
  await run(mugs, { ...price, unit_price: '13' }, '')
  await run(mugs, { ...price, total: '36' }, '')
  await run(mugs, { unit_price: '', total: '' }, '')
  await run('3 books at 12.35 EUR apiece', { ...price, unit_price: '12.35' }, '3705')
  await run('1.000 posters at 12 EUR', { ...price, quantity: '1000' }, '1200000')
  await run('I sold 3 mugs for 12 EUR each and 2 caps for 10 EUR each', {}, '')
  await run('3 tickets at 12 EUR, got 30 EUR so far', total, '3000')
})

replay('correct the payer without adding a transfer', 11, async (t, check) => {
  for (const [q, name, amount, when, accepted, type = 'correction'] of [
    ['Sorry, the 200 EUR was from Hanna, not Anna', 'Hanna', '200', '', true],
    ['Sorry, it was from Hanna, not Anna', 'Hanna', '', '', true],
    ['It was Hanna who paid the 200 EUR, not Anna', 'Hanna', '200', '', true],
    ['It was Hanna who paid the 200 EUR, not Anna', 'Hanna', '200', '', false],
    ['The 200 EUR today was from Hanna, not Anna', 'Hanna', '200', 'today', true, 'statement'],
    ['I meant Anna Keller paid me the 200 EUR', 'Anna Keller', '200', '', true],
    ['Not Anna, Hanna paid me 200 EUR today', 'Hanna', '200', 'today', true],
    ['The 200 EUR from Anna was actually from the company Annex', 'Annex', '200', '', true],
    ['No fue Anna, fue Marta quien pagó los 200 EUR', 'Marta', '200', '', true],
  ] as const) {
    const { memory, send, accept, home } = trial(t)
    const initial = 'Anna paid me 200 EUR today'
    await send(20, initial, [fact(initial, '200', 'Anna', 'income', 'today', { currency: 'EUR' })])
    if (accepted) accept()
    const result = await send(20, q, k => [fact(q, amount, name, 'income', when,
      { action: 'correction', currency: amount ? 'EUR' : '', replaces: k[0]!.id })], { type })
    const cards = memory.suggestions()
    accept()
    const [row] = memory.facts()
    const text = readPage(home, 'map:finance/income')?.text ?? ''
    check(q, memory.facts().length === 1 && row?.person === name && row?.amount === '20000' &&
      cards.length === 1 && cards[0]?.action === (accepted ? 'change' : 'add') &&
      text.includes(name) && text.match(/200/g)?.length === 1 && !text.includes('not Anna'), [result, text])
  }
  for (const replaces of ['99', '1']) {
    const { memory, send } = trial(t)
    const initial = 'Anna paid me 200 EUR today'
    await send(20, initial, [fact(initial, '200', 'Anna', 'income', 'today')])
    const q = 'The 200 EUR was from Hanna, not Anna'
    const result = await send(21, q, [fact(q, '200', 'Hanna', replaces === '1' ? 'expense' : 'income', '',
      { action: 'correction', currency: 'EUR', replaces })], { type: 'correction' })
    check('dropped target ' + replaces, memory.facts().length === 1 && memory.facts()[0]?.person === 'Anna' &&
      result.answer.includes('Which payment did you mean?'), result)
  }
})

// Hana's trace kept the labels, picks and source spans. Wording and Map
// targets below come from the corresponding saved facts and cards.
const august = (day: number) => '2027-08-' + String(day).padStart(2, '0')
const hanaIncome = 'map:finance/income'
const chart = 'map:business/chart-reviews'
const discord = 'map:business/discord'

replay('Hana payments and lookups', 17, async (t, check) => {
  const { home, memory, page, accept, send } = trial(t)
  page('finance/income', 'Income: prop-firm payouts, Discord subscriptions, template sales, chart reviews.')
  page('business/chart-reviews', 'Chart reviews. Chart review: 90 EUR, 30 min. 3-review bundle 240.')
  page('team', 'Marlene Roth (video editor).')
  const jonas = 'Jonas Keller paid his 25 for discord this morning'
  const first = await send(august(10), jonas, [fact(jonas, '25', 'Jonas Keller', 'expense', 'this morning',
    { action: 'new', about: discord, text: 'Jonas Keller paid 25 for his Discord membership.' })], { scope: 'topic' })
  check('11 clarify before filing', first.answer.endsWith('Did Jonas Keller pay you, or did you pay Jonas Keller?') &&
    !memory.suggestions().length && !memory.facts().some(f => f.flow), first.answer)
  const reply = 'He paid me'
  await send(august(10), reply, k => [fact(reply, '', 'Jonas Keller', 'income', '',
    { action: 'correction', replaces: k.find(f => f.person === 'Jonas Keller')?.id })])
  check('11 confirmed income', memory.suggestions()[0]?.about === hanaIncome && memory.facts()[0]?.flow === 'income')
  accept()
  const juni = 'Juni paid me 90 for her chart review yesterday'
  await send(august(11), juni, [fact(juni, '90', 'Juni', 'income', 'yesterday', { action: 'new', currency: 'EUR', about: chart })],
    { operation: 'income', scope: 'topic', subject: 'chart review' })
  accept()
  const list = (day: number, matches: number[], session: string) => send(august(day), 'list the payments from Juni Hofer', [],
    { type: 'request', operation: 'recall', scope: 'party', subject: 'Juni Hofer', matches },
    k => marker('INCOME', 'Juni Hofer', 'party', { matches: k.filter(f => f.person === 'Juni').map(f => f.id) }), session)
  const single = await list(11, [1], 'juni')
  both(check, '20 short payer, full lookup', single, includes(august(10), '90'))
  check('20 no approval reminder', !single.answer.includes('Waiting for your OK'))
  const mira = 'Mira Adler hat vor zwei Tagen 90 Euro fuer ihre Chart Review bezahlt'
  await send(august(15), mira, [fact(mira, '90', 'Mira Adler', 'income', 'vor zwei Tagen', { about: chart, currency: 'EUR' })],
    { scope: 'party', language: 'de', subject: 'Mira Adler' })
  accept()
  const again = 'Juni paid another 90 for a second review'
  await send(august(16), again, [fact(again, '90', 'Juni', 'income', '', { action: 'new', about: chart })], { scope: 'all' })
  const yes = 'no, its another one. second review, different day'
  await send(august(16), yes, [fact(yes, '90', '', 'income', '', { action: 'new', about: chart })],
    { confirmation: 'new', operation: 'income', scope: 'party' })
  accept()
  const mai = 'Mai Capital'
  const request = 'Mai Capital payout 2 requested, 1200 USD, not landed yet'
  await send(august(17), request, [fact(request, '1200', mai, 'unpaid', '', { currency: 'USD', about: hanaIncome })],
    { scope: 'party', subject: mai })
  accept()
  const ruben = 'Ruben paid 90 for a review just now'
  await send(august(17), ruben, [fact(ruben, '90', 'Ruben', 'income', 'just now', { action: 'new', about: chart })],
    { operation: 'income', scope: 'party', subject: 'Ruben' })
  accept()
  const sophie = 'Sophie renewed her discord last Thursday, 25'
  await send(august(17), sophie, [fact(sophie, '25', 'Sophie', 'income', 'last Thursday', { action: 'new', about: discord })],
    { operation: 'income', scope: 'topic' })
  accept()
  const broker = 'the broker paid the 600 for the stream sponsorship today'
  await send(august(18), broker, [fact(broker, '600', 'the broker', 'income', 'today', { action: 'new', about: 'map:business' })],
    { operation: 'income', scope: 'topic', subject: 'stream sponsorship' })
  check('75 income link', !!memory.visibleTurns('work').at(-1)?.links.includes(hanaIncome))
  check('75 income card', memory.suggestions()[0]?.about === hanaIncome, memory.suggestions()[0]?.about)
  accept()
  const thanks = 'thanks Marlene for the stream edits', expense = 'i sent you the 150 today'
  await send(august(18), thanks + ', ' + expense, [
    fact(thanks, '', '', 'detail', '', { text: 'Marlene Roth is the video editor.', action: 'keep', about: 'map:team' }),
    fact(expense, '150', '', 'expense', 'today', { text: 'I paid Marlene Roth 150 for stream edits.' })
  ], { type: 'mixed', operation: 'expense', scope: 'party', subject: 'stream edits' })
  accept()
  const two = (s: string) => includes(august(10), august(16))(s) && s.match(/90/g)?.length === 2
  both(check, '81', await list(19, [1, 2], 'juni'), two)
  const tom = 'Tom paid his discord 25 today'
  await send(august(19), tom, [fact(tom, '25', 'Tom', 'income', '', { about: discord })], { scope: 'party', subject: 'Tom' })
  accept()
  const landed = 'Mai Capital payout 2 landed today, 1200 usd'
  await send(august(20), landed, k => [fact(landed, '1200', mai, 'income', 'today', { action: 'detail', currency: 'USD',
    replaces: k.find(f => f.text === request)?.id })], { operation: 'income', scope: 'party', subject: mai })
  check('63 → 85 update', memory.suggestions()[0]?.beforeText === request, memory.suggestions()[0]?.action)
  accept()
  check('85 one line', !memory.facts().some(f => f.kind === 'unpaid') &&
    readPage(home, hanaIncome)?.text.match(/1200/g)?.length === 1)
  both(check, '100', await list(23, [], 'exam'), two)
  both(check, '77 → 109', await send(august(23), 'What did I pay Marlene and when?', [],
    { operation: 'expense', scope: 'party', matches: [1] },
    k => marker('EXPENSE', '', 'party', { matches: k.filter(f => f.flow === 'expense' && f.text.includes('Marlene')).map(f => f.id) }), 'exam'),
  includes('Marlene', '150', august(18)))
  const all = await send(august(23), 'How much did I make in August?', [],
    { operation: 'income', scope: 'topic', matches: [1, 2, 3, 5, 8, 9, 11, 12, 13, 14, 15, 16, 18, 19, 20] },
    k => marker('INCOME', '', 'all', { total: true, matches: k.filter(f => ['Tom', 'Sophie', 'Elif', 'Jonas Keller', 'the broker'].includes(f.person!)).map(f => f.id) }), 'exam')
  both(check, '111 overview ignores partial picks', all, includes('Ruben', '1,200', '600', 'broker', august(16), august(17), 'Money'))
  both(check, '111 confirmed direction', all, includes('From Jonas Keller'))
  both(check, '111 only incoming payments', all, s => s.match(/^• /gm)?.length ===
    memory.facts().filter(f => f.flow === 'income' && !f.amount?.startsWith('-')).length)
  both(check, '112', await send(august(23), 'Wann hat Mira Adler bezahlt und wie viel?', [],
    { operation: 'recall', scope: 'party', language: 'de', subject: 'Mira Adler', matches: [1] },
    marker('INCOME', 'Mira Adler', 'party', { language: 'de', matches: [1] }), 'exam'), includes('Zahlungen', 'Mira Adler', august(13)))
  both(check, '113', await send(august(23), 'Wie viel kostet eine Chart Review und wie lange dauert sie?', [],
    { operation: 'recall', scope: 'topic', language: 'de', subject: 'Chart Review' },
    marker('PRICE', 'Chart Review', 'topic', { language: 'de' }), 'exam'), includes('90', '30 Minuten'))
  const another = 'Juni König paid me 50 today'
  await send(august(23), another, [fact(another, '50', 'Juni König', 'income', 'today')])
  both(check, 'conflicting surname', await list(23, [], 'exam'), text => !/90|50/.test(text))
})

replay('Hana currency and sale evidence', 8, async (t, check) => {
  const { memory, accept, send } = trial(t)
  const initial = 'Mai Capital paid 1850 USD today'
  await send(august(9), initial, [fact(initial, '1850', 'Mai Capital', 'income', 'today', { currency: 'USD' })])
  accept()
  const msg = 'gestern hat Elif 25 fuer discord bezahlt'
  const reply = 'Elif hat gestern, am 12. August, 25 USD für ihre Discord-Mitgliedschaft bezahlt.'
  const result = await send(august(13), msg, [fact(msg, '25', 'Elif', 'income', 'gestern',
    { action: 'new', about: discord, currency: 'USD', text: 'Elif zahlte 25 USD für ihre Discord-Mitgliedschaft.' })],
    { scope: 'party', language: 'de' }, reply)
  both(check, '31 unverified currency in reply', result, s => s.includes('25') && !s.includes('USD'))
  const card = memory.suggestions()[0]
  check('31 unknown currency', !memory.facts().find(f => f.person === 'Elif')?.currency &&
    !!card && !card.afterText.includes('USD'), card?.afterText)
  const fix = 'nein, Elif zahlt in euro, nicht dollar'
  const answer = await send(august(13), fix, k => [fact('Elif zahlt in euro, nicht dollar', '25', 'Elif', 'income', '',
    { action: 'correction', replaces: k.find(f => f.person === 'Elif')?.id, about: discord, currency: 'EUR' })],
  { type: 'correction', scope: 'party', language: 'de' })
  const rows = memory.facts().filter(f => f.person === 'Elif')
  check('32 confirmed currency', rows.length === 1 && rows[0]?.currency === 'EUR' && localDay(rows[0].validFrom) === august(12) &&
    !answer.answer.includes('Which payment'), [answer.answer, rows[0]?.currency])
  check('32 one current card', memory.suggestions().length === 1 && /€|EUR/.test(memory.suggestions()[0]!.afterText))
  accept()
  const eur = 'Mai Capital payout landed today, 980 euros', correction = 'the Mai Capital payout was dollars, not euros'
  await send(august(14), eur, [fact(eur, '980', 'Mai Capital', 'income', 'today',
    { text: 'Mai Capital payout of 980 EUR received.', currency: 'EUR', action: 'new' })])
  await send(august(14), correction, k => [fact(correction, '980', 'Mai Capital', 'income', '', { currency: 'USD',
    action: 'correction', replaces: k.find(f => f.text.includes('980'))?.id })],
  { type: 'correction', scope: 'party', subject: 'Mai Capital' })
  check('43 → 44 selected currency change', memory.facts().filter(f => f.person === 'Mai Capital' && f.currency === 'USD').length === 2)
  accept()
  const q = 'sold 3 templates at 29 this morning'
  const labels = { type: 'statement', operation: 'income', scope: 'topic' }
  const old = await send(august(21), q, [fact(q, '29', '', 'sale', '', { quantity: '3', action: 'new', about: hanaIncome })], labels)
  check('90 old amount is ambiguous', old.answer.includes('How much was it in total?') && !memory.suggestions().length,
    [old.answer, memory.suggestions()[0]?.afterText])
  await send(august(21), q, [fact(q, '', '', 'sale', '', { quantity: '3', unit_price: '29', total: '', action: 'new', about: hanaIncome })], labels)
  const sale = memory.facts().find(f => f.amount === '8700')
  check('90 explicit unit price', !!sale && localDay(sale.validFrom) === august(21) && !sale.currency, sale?.text)
  check('90 card total', !!memory.suggestions()[0]?.afterText.includes('87'))
})

replay('Hana schedule and handover cards', 6, async (t, check) => {
  const { home, memory, page, accept, send } = trial(t)
  const prior = 'Weekly live stream Tuesdays at 18:00 with Tobi Kern.'
  const move = 'ab jetzt streame ich dienstags um 16 Uhr'
  const schedule = 'map:schedule'
  await send(august(12), 'stream moved, from now on the live stream is Tuesdays 18:00',
    [fact('stream moved, from now on the live stream is Tuesdays 18:00', '', '', 'detail', '',
      { action: 'change', about: schedule, text: prior })], { type: 'correction', scope: 'topic' })
  accept()
  await send(august(17), move, k => [fact(move, '', '', 'detail', '', { action: 'change', about: schedule,
    replaces: k.find(f => f.text.includes('18:00'))?.id, oldLine: prior, text: prior.replace('18:00', '16:00') })],
  { type: 'correction', scope: 'topic', subject: 'stream', language: 'de' })
  const change = memory.suggestions()[0]
  check('61 clean clock change', change?.action === 'change' && change.afterText === prior.replace('18:00', '16:00'), change?.afterText)
  accept()
  const raw = trial(t)
  await raw.send(august(12), prior, [fact(prior, '', '', 'detail', '', { about: schedule })])
  raw.accept()
  await raw.send(august(17), move, [fact(move, '', '', 'detail', '', { action: 'change', about: schedule,
    replaces: '1', oldLine: prior })], { type: 'correction', scope: 'topic', subject: 'stream', language: 'de' })
  check('61 echoed wording', raw.memory.suggestions()[0]?.afterText === prior.replace('18:00', '16:00'),
    raw.memory.suggestions()[0]?.afterText)
  raw.accept()
  const extra = 'ab jetzt streame ich dienstags um 17 Uhr mit Emma'
  await raw.send(august(18), extra, [fact(extra, '', '', 'detail', '', { action: 'change', about: schedule,
    replaces: '1' })], { type: 'correction', scope: 'topic', subject: 'stream', language: 'de' })
  check('61 additional details', !!raw.memory.suggestions()[0]?.afterText.includes('Emma'))
  const before = 'Team: Lukas Weber (Discord moderator).'
  page('team', before + ' Lukas Brandl (tax advisor).')
  const left = 'Lukas Weber stepped down as discord mod.', next = 'Anna Pichler is taking over the moderation'
  const who = (quote: string, name: string, text: string) => fact(quote, '', name, 'person', '',
    { text, about: 'map:team', oldLine: before, action: 'change' })
  await send(august(17), left + ' ' + next, [who(left, 'Lukas Weber', 'Lukas Weber is no longer a Discord moderator.'),
    who(next, 'Anna Pichler', 'Anna Pichler is the Discord moderator.')], { scope: 'all' })
  const cards = memory.suggestions()
  check('67 one replacement', cards.length === 2 && cards.filter(s => s.beforeText === before).length === 1, cards.map(s => s.action))
  const saved = cards.length === 2 && cards[0]!.beforeText !== cards[1]!.beforeText
    ? cards.map(s => memory.decideCard(s.id, 'accept')) : []
  const team = readPage(home, 'map:team')?.text ?? ''
  check('67 both approved', includes('no longer', 'Anna Pichler', 'Lukas Brandl')(team), team)
  check('67 accepted fact ID', saved.length === 2 &&
    saved.every((s, i) => memory.visibleFacts().some(f => f.id === s.fact && f.text === cards[i]?.afterText)))
})

// Round 6 probes. The reviewer supplies the payment verb in the quote
// but normally omits "me" from the shorter sentence shown on a card.
const r6 = (quote: string, person = 'Anna', amount = '200', extra = {}) =>
  fact(quote.replace(' me ', ' '), amount, person, 'income', quote.includes('today') ? 'today' : '',
    { quote, currency: quote.includes('EUR') ? 'EUR' : '', action: 'new', ...extra })

replay('r6-month receipt detail and dates', 20, async (t, check) => {
  const full = 'Anna paid me 200 EUR today', bare = 'Anna paid me 200 today'
  for (const [first, next] of [[full, bare], [bare, full]] as const) {
    for (const action of ['same', 'new', 'add']) for (const picked of [true, false]) {
      const { memory, send } = trial(t)
      await send(3, first, [r6(first)])
      const result = await send(3, next, k => [r6(next, 'Anna', '200', { action, replaces: picked ? k[0]!.id : '' })])
      const [row] = memory.facts()
      const asked = memory.openPayments().length
      const ok = action === 'same' ? !asked && row?.currency === 'EUR' && result.answer.includes('counted once') :
        asked === 1 && result.answer.includes('same') && (row?.currency || '') === (first === full ? 'EUR' : '')
      check([first, action, picked].join(' '), memory.facts().length === 1 && ok, [result.answer, row?.currency, asked])
    }
  }
  for (const [day, when, ask] of [['2027-05-03', 'today', true], ['2027-05-20', 'today', true],
    ['2027-06-01', 'yesterday', true], ['2027-06-03', 'today', false]] as const) {
    const { memory, send } = trial(t)
    await send(when === 'yesterday' ? 31 : 3, full, [r6(full)])
    const q = full.replace('today', when)
    await send(day, q, [r6(q, 'Anna', '200', { when })])
    check(day + when, memory.facts().length === (ask ? 1 : 2) && !!memory.openPayments().length === ask)
  }
  for (const action of ['new', 'same']) {
    const { memory, send } = trial(t)
    await send(3, full, [r6(full)])
    const usd = full.replace('EUR', 'USD')
    const result = await send(3, usd, [r6(usd, 'Anna', '200', { currency: 'USD', action })])
    check('different known currencies ' + action, action === 'new' ?
      memory.facts().length === 2 && !memory.openPayments().length :
      memory.facts().length === 1 && result.answer.includes('Which payment'), result.answer)
  }
  const unknown = trial(t)
  const late = 'Anna paid me 200 EUR last week'
  await unknown.send(20, late, [r6(late, 'Anna', '200', { action: 'same', when: 'last week' })])
  check('undated repeat with no original', !unknown.memory.facts().length, unknown.memory.facts())
  const { memory, send } = trial(t)
  await send(3, full, [r6(full)])
  await send(4, 'Sorry, Anna paid 250, not 200', [r6('Sorry, Anna paid 250, not 200', 'Anna', '250',
    { action: 'correction', replaces: '1' })], { type: 'correction' })
  check('correction inherits original unit', memory.facts().length === 1 && memory.facts()[0]?.amount === '25000' &&
    memory.facts()[0]?.currency === 'EUR')
})

replay('r6-name short and full payers', 16, async (t, check) => {
  const pay = (person: string, action = 'new') => r6(person + ' paid me 45 EUR today', person, '45', { action })
  for (const [a, b] of [['Juni', 'Juni Hofer'], ['Juni Hofer', 'Juni'], ['Ben', 'Ben Keller'], ['Ben Keller', 'Ben']] as const) {
    const { memory, send, accept } = trial(t)
    await send(20, pay(a).quote, [pay(a)])
    accept()
    const result = await send(20, pay(b).quote, [pay(b)])
    check(a + ' then ' + b, memory.facts().length === 1 && memory.openPayments().length === 1 &&
      result.answer.includes('same'), result.answer)
    const same = await send(20, pay(b).quote, [pay(b, 'same')])
    check('confirmed ' + b, memory.facts().length === 1 && !memory.openPayments().length &&
      memory.facts()[0]?.person === (a.length > b.length ? a : b) && same.answer.includes('counted once') &&
      !same.answer.includes("haven't added"), [same.answer, memory.facts().map(f => f.person), memory.openPayments()])
  }
  for (const [a, b] of [['Juni Hofer', 'Juni Bauer'], ['Ana', 'Anabel'], ['Annabel', 'Anna']] as const) {
    const { memory, send } = trial(t)
    for (const name of [a, b]) await send(20, pay(name).quote, [pay(name)])
    check(a + ' separate from ' + b, memory.facts().length === 2 && !memory.openPayments().length)
  }
  const { memory, send } = trial(t)
  for (const name of ['Juni Hofer', 'Juni Bauer']) await send(20, pay(name).quote, [pay(name)])
  const shortened = trial(t)
  const long = pay('Juni Hofer'), short = pay('Juni', 'add')
  await shortened.send(20, long.quote, [long])
  await shortened.send(20, short.quote, [short])
  check('shortened name without intent', shortened.memory.openPayments().length === 1)
  const both = trial(t)
  const start = 'Juni paid me 45 today'
  await both.send(20, start, [r6(start, 'Juni', '45')])
  const original = both.memory.facts()[0]!
  await both.send(20, long.quote, [pay('Juni Hofer', 'same')])
  const completed = both.memory.facts()[0]!
  check('both fields on a pending card', completed.id === original.id && completed.currency === 'EUR' &&
    completed.person === 'Juni Hofer' && both.memory.suggestions().length === 1 &&
    includes('Juni Hofer', '€45')(both.memory.suggestions()[0]!.afterText), both.memory.suggestions())
  const unclear = await send(20, pay('Juni').quote, [pay('Juni', 'same')])
  check('ambiguous short name', memory.facts().length === 2 && unclear.answer.includes('Which payment'), unclear.answer)
  const miss = await send(20, pay('Nora').quote, [pay('Nora', 'same')])
  check('no matching payer', memory.facts().length === 2 && miss.answer.includes('Which payment'), miss.answer)
  const empty = trial(t)
  const none = await empty.send(20, pay('Ben').quote, [pay('Ben', 'same')])
  check('no prior receipts', !empty.memory.facts().length && none.answer.includes('Which payment'), none.answer)
})

replay('r6-last cross-session repeats', 9, async (t, check) => {
  const full = 'Anna paid me 200 EUR today for coaching', bare = 'Anna paid me 200 for coaching today'
  for (const [a, b] of [[full, bare], [bare, full]] as const) for (const action of ['same', 'new']) {
    const { memory, send, accept } = trial(t)
    await send(20, a, [r6(a)])
    accept()
    const result = await send(20, b, [r6(b, 'Anna', '200', { action })], {}, 'OK', 'other')
    check(a + action, memory.facts().length === 1 && (action === 'same' ?
      memory.facts()[0]?.currency === 'EUR' && result.answer.includes('counted once') :
      memory.openPayments().length === 1 && result.answer.includes('same')), result.answer)
    if (action === 'new') await send(20, 'The same one', [], { type: 'statement', confirmation: 'same' }, 'OK', 'other')
    accept()
    const reply = await send(21, 'What did Anna pay me?', [], { operation: 'recall' }, marker('INCOME', 'Anna', 'party'))
    check('confirmed ' + a + action, memory.facts().length === 1 && !memory.openPayments().length &&
      reply.answer.match(/€200/g)?.length === 1, reply.answer)
  }
  const { memory, send } = trial(t)
  await send(20, 'My currency is EUR', [fact('My currency is EUR', '', '', 'currency', '', { currency: 'EUR' })])
  await send(20, full, [r6(full)])
  await send(20, bare, [r6(bare, 'Anna', '200', { action: 'same' })])
  check('explicit preference', memory.facts().filter(f => f.flow).length === 1 && !memory.openPayments().length)
})

replay('r6-dir terse bills and explicit recipients', 24, async (t, check) => {
  const cases = [
    ['I paid Jonas 25 EUR', 'Jonas'], ['Jonas: paid 25 EUR for the photos', 'Jonas'],
    ['Canva paid 25 EUR today', 'Canva', 'ask'], ['Canva, paid 25 EUR', 'Canva'], ['Canva - paid 25 EUR', 'Canva'],
    ['Jonas paid 25 EUR for my train ticket', 'Jonas', 'ask'], ['Jonas paid the printer 25 EUR for me', 'Jonas'],
    ['Jonas paid 25 EUR, I sent it this morning', 'Jonas'], ['Jonas paid by me, 25 EUR', 'Jonas'],
    ['Paid Jonas 25 EUR', 'Jonas'], ['Rent paid 25 EUR', 'Rent', 'ask'], ['Landlord paid 25 EUR rent', 'Landlord', 'ask'],
    ['Jonas paid back 25 EUR', 'Jonas', 'ask'], ['Jonas paid out 25 EUR commission', 'Jonas', 'ask'],
    ['Jonas paid in full, 25 EUR from me', 'Jonas'], ['Jonas paid me 25 EUR', 'Jonas', 'income'],
    ['Jonas has been paid 25 EUR', 'Jonas'], ['Today Jonas paid me 25 EUR', 'Jonas', 'income'],
    ['Jonas m’a payé 25 EUR', 'Jonas', 'income'], ['Tina paid us 25 EUR', 'Tina', 'income'], ['Rent paid 900', 'Rent', 'ask'], ['Jonas paid 25 EUR today', 'Jonas', 'income', 'income']
  ] as const
  const bill = (q: string, name: string, amount: string, kind = 'expense') =>
    r6(q, name, amount, { kind, about: 'map:finance/expenses' })
  for (const [q, name, expected = 'expense', kind] of cases) {
    const { memory, send } = trial(t)
    const { answer } = await send(20, q, [bill(q, name, q.includes('900') ? '900' : '25', kind)])
    check(q, expected === 'ask' ? answer.includes('Did ' + name + ' pay you') && !memory.facts().some(f => f.flow)
      : memory.facts()[0]?.flow === expected, [answer, memory.facts()[0]?.flow])
  }
  for (const [a, b, directions] of [
    [bill('Canva paid 25 EUR', 'Canva', '25'), bill('Adobe paid 60 EUR', 'Adobe', '60'), 'ask'],
    [r6('Jonas paid me 25 EUR', 'Jonas', '25'), bill('I paid Jonas 30 EUR', 'Jonas', '30'), 'expense,income']
  ] as const) {
    const { memory, send } = trial(t)
    const { answer } = await send(20, a.quote + ' and ' + b.quote, [a, b])
    check(a.quote, directions === 'ask' ? includes('Did Canva', 'Did Adobe')(answer) && !memory.facts().some(f => f.flow)
      : memory.facts().map(f => f.flow).sort().join() === directions, answer)
  }
})

replay('r6-direction payer questions and answers', 22, async (t, check) => {
  for (const [phrase, firstPerson] of [
    ['paid 25 EUR', 'we got the receipt'], ['hat 25 EUR bezahlt', 'ich habe den Beleg'],
    ['a payé 25 EUR', 'nous avons la facture'], ['pagó 25 EUR', 'yo tengo el recibo'],
    ['ha pagato 25 EUR', 'io ho la ricevuta'], ['pagou 25 EUR', 'nós temos o recibo'],
    ['heeft 25 EUR betaald', 'wij hebben de bon']
  ] as const) {
    const prompt = 'Elif ' + phrase
    for (const q of [prompt, prompt + ', ' + firstPerson]) {
      const { memory, send } = trial(t)
      const { answer } = await send(20, q, [r6(q, 'Elif', '25', { kind: 'expense' })])
      check(q, q === prompt ? answer.includes('Did Elif pay you') && !memory.suggestions().length :
        memory.facts()[0]?.flow === 'expense', answer)
    }
  }
  for (const flow of ['expense', 'income']) {
    const { memory, send, accept } = trial(t)
    const q = 'Elif hat 25 EUR bezahlt'
    const labels = [r6(q, 'Elif', '25', { kind: 'expense', about: 'map:finance/expenses' })]
    await send(20, q, labels)
    const repeat = await send(20, q, labels)
    check(flow + ' ask once', !repeat.answer.includes('Did Elif') && !memory.facts().some(f => f.flow), repeat.answer)
    const reply = flow === 'income' ? 'She paid me' : 'I paid her'
    await send(21, reply, [fact(reply, '', '', flow)])
    accept()
    const rows = memory.facts()
    check(flow + ' original receipt', rows.length === 1 && rows[0]?.flow === flow && rows[0].amount === '2500' &&
      rows[0].currency === 'EUR' && rows[0].person === 'Elif' && rows[0].text.includes('2027-05-20'), rows)
  }

  const { memory, send } = trial(t)
  const q = 'Maya paid 25 EUR yesterday'
  await send(20, q, [fact(q, '25', 'Maya', 'expense', 'yesterday')])
  for (const op of ['income', 'expense']) {
    const result = await send(20, 'List my ' + op + ' payments', [], { operation: op, scope: 'all' },
      marker(op.toUpperCase(), '', 'all'), 'lookup')
    check(op + ' excludes unclear payment', !result.answer.includes('Maya') && !result.answer.includes('25'), result.answer)
  }
  const other = 'Maya paid me 25 EUR today'
  await send(21, other, k => [fact(other, '25', 'Maya', 'income', 'today', { action: 'new', replaces: k[0]?.id })])
  check('new payment cannot answer for the earlier day', memory.facts().some(f => !f.flow && f.person === 'Maya') &&
    memory.facts().some(f => f.flow === 'income' && localDay(f.validFrom) === '2027-05-21'), memory.facts())
  const later = 'For the earlier one, I paid Maya'
  await send(21, later, k => [fact(later, '', 'Maya', 'expense', '',
    { action: 'correction', replaces: k.find(f => f.person === 'Maya' && !f.flow)?.id })])
  check('confirm original by ID', memory.facts().some(f => f.flow === 'expense' &&
    localDay(f.validFrom) === '2027-05-19') && memory.facts().length === 2, memory.facts())
})

replay('r6-land pending to paid by ID', 11, async (t, check) => {
  const about = 'map:clients/nike'
  for (const mode of ['detail', 'new', 'sale-then-payment', 'correction', 'same', 'add', 'waiting', 'dismiss', 'wrong', 'two', 'bare']) {
    const { home, memory, send, accept, page } = trial(t)
    page('finance/income', '# Income')
    for (const amount of (['two', 'wrong'].includes(mode) ? ['500', '300'] : ['500'])) {
      const q = 'I requested a ' + amount + ' EUR payout from Nike'
      await send(august(18), q, [r6(q, 'Nike', amount, { kind: 'unpaid', action: 'add', key: 'nike ' + amount, about })])
    }
    if (mode !== 'waiting') accept()
    const amount = ['wrong', 'two'].includes(mode) ? '300' : '500'
    const q = 'The ' + amount + (mode === 'bare' ? '' : ' EUR') + ' from Nike landed today'
    const action = ['waiting', 'dismiss', 'wrong', 'two', 'bare'].includes(mode) ? 'detail' : mode
    await send(august(20), q, k => [r6(q, 'Nike', amount, { action,
      replaces: k.find(f => f.text.includes(mode === 'two' ? '300' : '500'))?.id })])
    const [card] = memory.suggestions()
    if (mode === 'dismiss' && card) memory.decide(card.id, 'reject')
    else accept()
    const body = readPage(home, about)?.text ?? ''
    const paid = memory.facts().filter(f => f.flow)
    const open = memory.facts().filter(f => f.kind === 'unpaid')
    check(mode, mode === 'wrong' ? open.length === 2 && !body.includes('landed') :
      mode === 'dismiss' ? open.length === 1 && !paid.length && body.includes('requested') :
      paid.length === 1 && paid[0]?.amount === amount + '00' && localDay(paid[0].validFrom) === august(20) &&
      open.length === Number(mode === 'two') && body.includes('landed') && !body.includes('requested a ' + amount),
    [body, paid.length, open.length, card?.action])
  }
})

replay('r6-sale stated units and repeat labels', 14, async (t, check) => {
  const mugs = 'I sold 3 mugs for 12 EUR each'
  for (const q of ['I sold 3 mugs for 12 euros each', 'I sold 3 mugs for 12 dollars each', 'I sold three mugs, each for 12 EUR',
    'Sold 3 mugs @ 12 EUR', 'Ich habe 3 Tassen für je 12 Euro verkauft', 'Vendí 3 tazas a 12 euros cada una',
    'J’ai vendu 3 tasses à 12 euros pièce', ...[' to 2 people', ', 7 left', ', order 118', ', so 36 EUR'].map(end => mugs + end)]) {
    const { send, memory } = trial(t)
    await send(20, q, [r6(q, '', '', { kind: 'sale', quantity: '3', unit_price: '12', total: '' })])
    check(q, memory.facts()[0]?.amount === '3600')
  }
  for (const action of ['same', 'new', 'absent']) {
    const { send, memory } = trial(t)
    const order = { kind: 'sale', quantity: '3', unit_price: '12', total: '' }
    if (action !== 'absent') await send(20, mugs, [r6(mugs, '', '', order)])
    const result = await send(20, mugs, [r6(mugs, '', '', { ...order, action: action === 'absent' ? 'same' : action })])
    check(action, action === 'absent' ? result.answer.includes('Which payment') && !memory.facts().length :
      memory.facts().length === 1 && (action === 'same' ? result.answer.includes('counted once') : memory.openPayments().length === 1),
    result.answer)
  }
})

// Rafa replay. Numbers refer to the real trace. Rejoin quoted spans to
// the transcript, resolve picks by subject, and use stored text where
// available. Free-form model text is not part of the trace.
const sep = (day: number) => '2027-09-' + String(day).padStart(2, '0')
const rafaIncome = 'map:business/finance/income'
const rafaExpenses = 'map:business/finance/spending'

replay('Rafa payment approval and rejection', 15, async (t, check) => {
  const { home, page, send, memory, accept } = trial(t)
  page('business/finance/income', '# Income')
  const payers = ['Domingo Reis', 'Ana Souza']
  const aug = 'Domingo Reis and Ana Souza each paid their Patreon 25 USD on Aug 1'
  const first = await send('2027-08-30', aug + ', same as always', payers.map(p =>
    fact(aug, '25', p, 'income', '', { currency: 'USD', action: 'new', about: rafaIncome })),
  { scope: 'topic', subject: 'Patreon' }, 'OK', 'patreon')
  const cards = memory.suggestions()
  check('5 shared Aug 1', cards.length === 2 && !first.answer.includes('What day') &&
    cards.every(s => s.afterText.includes('2027-08-01')), first.answer)
  check('5 distinct receipts', new Set(cards.map(s => s.afterText)).size === 2 &&
    cards.every(s => payers.filter(p => s.afterText.includes(p)).length === 1), cards.map(s => s.afterText))
  check('5 not yet saved', !memory.visibleFacts().length)
  check('5 cards read the fact', !memory.db.prepare("SELECT 1 FROM suggestions WHERE status='pending' AND afterText<>''").get())
  accept()
  memory.reflect()
  const accepted = memory.visibleFacts()
  check('5 no second write', accepted.length === 2 && cards.every(s => accepted.some(f => f.id === s.fact)) &&
    !memory.suggestions().length && readPage(home, rafaIncome)?.text.match(/25/g)?.length === 2)
  const q = 'Domingo Reis and Ana Souza paid their Patreon 25 each today, the 1st, same as last month'
  await send(sep(1), q, k => payers.map(p => fact(q, '25', p, 'income', 'today, the 1st',
    { action: 'repeat', replaces: k.find(f => f.person === p)?.id, currency: 'USD', about: rafaIncome })),
  { scope: 'party', subject: 'Patreon' }, 'OK', 'patreon')
  memory.reflect()
  const next = memory.suggestions()
  check('17 each gets one approval', next.length === 2 && new Set(next.map(s => s.fact)).size === 2 &&
    next.every(s => s.status === 'pending') && new Set(next.map(s => s.afterText)).size === 2, next.map(s => s.afterText))
  const list = (name: string, period: string, session: string) =>
    send(sep(13), name === payers[0] ? 'What did Domingo Reis pay me on September 1st?' : 'What did Ana Souza pay me in August?',
      [], { operation: name === payers[0] ? 'recall' : 'income', scope: 'party', subject: name, period },
      k => marker('INCOME', name, 'party', { matches: name === payers[0] ? [] : k.map(f => f.id) }), session)
  const pending = await list(payers[0]!, 'September 1st', 'preview')
  check('20 pending identified', !pending.answer.includes('25') || /pending|approval/i.test(pending.answer), pending.answer)
  const reject = next.find(s => s.afterText.includes('Ana Souza'))
  if (reject) memory.decide(reject.id, 'reject')
  check('22 reject just Ana', memory.suggestions().length === 1 && memory.visibleFacts().length === 2)
  accept()
  check('21 alternative accept Domingo', memory.visibleFacts().length === 3 && memory.facts().filter(f => f.person === 'Ana Souza').length === 1)
  both(check, '108', await list(payers[0]!, 'September 1st', 'exam'), includes('Domingo Reis', sep(1), '$25'))
  both(check, '109', await list(payers[1]!, 'August', 'exam'), includes('Ana Souza', '2027-08-01', '$25'))

  const fan = 'sold a hoodie today to a fan, 159 USD'
  await send(sep(1), fan, [fact(fan, '', '', 'sale', 'today', { total: '159' })],
    { operation: 'income', scope: 'topic', subject: 'hoodie' }, 'OK', 'merch')
  const [original] = memory.suggestions()
  const edit = 'the hoodie was 159 BRL, not USD'
  const change = await send(sep(1), 'sorry typo, ' + edit, k => [fact(edit, '', '', 'sale', '', {
    action: 'correction', total: '159', currency: 'BRL', replaces: k.find(f => f.text.includes('fan'))?.id
  })], { type: 'correction', scope: 'topic' }, 'OK', 'merch')
  const [corrected] = memory.suggestions()
  check('18/19 one pending correction', memory.suggestions().length === 1 && !!corrected &&
    corrected.id === original?.id && corrected.fact === original.fact &&
    memory.facts(true).filter(f => f.amount === '15900').length === 1 &&
    includes('fan', 'BRL', '159')(corrected.afterText) && !/typo|USD/i.test(corrected.afterText), corrected?.afterText)
  check('19 pending versions hidden', !memory.visibleFacts().some(f => f.text.includes('159')) &&
    !change.answer.includes('Waiting for your OK'), change.answer)
  accept()
  const lookup = await send(sep(13), 'What did the fan pay for the hoodie on September 1?', [],
    { operation: 'recall', scope: 'topic', subject: 'hoodie', period: 'September 1' }, marker('INCOME', 'hoodie'), 'exam')
  both(check, '110', lookup, s => includes('BRL 159', sep(1))(s) && !/typo|USD/.test(s))
  check('19 only approved version', memory.visibleFacts().filter(f => f.text.includes('159')).length === 1)
})

replay('Rafa estimates and settlements', 13, async (t, check) => {
  for (const byId of [true, false]) {
    const { memory, page, home, send, accept } = trial(t)
    page('business/finance/income', '# Income')
    const q = 'YouTube shows my July ad money as estimated 1,400 USD, not paid yet'
    await send('2027-08-30', q, [fact(q, '1400', 'YouTube', 'unpaid', '', {
      about: rafaIncome, currency: 'USD', text: 'My YouTube ad revenue for July is estimated at 1,400 USD and has not been paid yet.'
    })], { scope: 'topic', period: 'July' })
    accept()
    const landed = 'the YouTube payout landed, 1,380 USD'
    await send(sep(5), landed, k => [fact(landed, '1380', 'YouTube', 'income', '', { currency: 'USD', action: 'new',
      replaces: byId ? k[0]?.id : '', about: rafaIncome, text: 'I received 1,380 USD from YouTube for ad revenue.'
    })], { operation: 'income', scope: 'topic', matches: byId ? ['1'] : [] })
    check('3/42 approval ' + byId, memory.suggestions()[0]?.beforeText.includes('1,400') === true)
    accept()
    check('42 one final amount ' + byId, memory.facts().length === 1 && memory.facts()[0]?.amount === '138000' &&
      !readPage(home, rafaIncome)?.text.includes('1,400'))
    if (!byId) continue
    for (const [q, language, period] of [
      ['How much did YouTube actually pay me for July?', 'en', 'July'],
      ['Quanto o YouTube me pagou de fato referente a julho?', 'pt', 'julho']
    ]) {
      const result = await send(sep(13), q!, [], { operation: 'income', language, scope: 'party', subject: 'YouTube', period },
        k => marker('INCOME', 'YouTube', 'party', { language, matches: [k.find(f => f.flow)?.id] }), 'exam')
      both(check, '93/104 ' + language, result, includes('1,380', sep(5)))
    }
  }

  const { memory, page, home, send, accept } = trial(t)
  page('business/finance/income', '# Income')
  const company = 'Março Games'
  const q = "Março Games signed the sponsored segment for the first week of September, 800 USD, they'll pay Saturday"
  const first = await send(sep(7), q, [fact(q, '', company, 'sale', '', { total: '800', about: rafaIncome }),
    fact(q, '', company, 'income', 'Saturday', { action: 'keep', currency: 'USD', about: rafaIncome })],
  { scope: 'party', subject: company })
  const [signed] = memory.suggestions()
  check('54 signed is unpaid', memory.facts()[0]?.kind === 'unpaid' && !memory.facts().some(f => f.flow) &&
    !first.answer.includes('How much') && !!signed && !signed.afterText.includes('09-04'), first.answer)
  const edit = '2027-09-07: Março Games signed a sponsored segment for the first week of September, 800 USD. Due Saturday 2027-09-11. Not paid yet.'
  if (signed) memory.decide(signed.id, 'accept', edit)
  check('54 edited agreement', !memory.facts().some(f => f.flow) && memory.facts()[0]?.person === company)
  const received = 'Março Games paid the 800 for the sponsored segment today'
  await send(sep(11), received, k => [fact(received, '800', company, 'income', 'today', { action: 'sale-then-payment',
    currency: 'USD', about: rafaIncome, replaces: k.find(f => f.text.includes('signed'))?.id })], { scope: 'party', subject: company })
  check('81 linked', memory.suggestions()[0]?.beforeText === edit)
  accept()
  const [paid] = memory.facts()
  check('81 one receipt', memory.facts().length === 1 && paid?.currency === 'USD' &&
    localDay(paid.validFrom) === sep(11) && !readPage(home, rafaIncome)?.text.includes('signed'))
  for (const language of ['en', 'pt']) {
    const result = await send(sep(13), language === 'en' ?
      'Did Março Games pay me for the sponsored segment? How much and when?' : 'Quanto o Março Games me pagou e quando?',
    [], { operation: 'income', language, scope: 'party', subject: company, matches: ['1'] },
    language === 'en' ? 'Yes.' : '[INCOME]', 'exam')
    check('128/131 ' + language, result.answer.includes(sep(11)) && result.answer.match(/\$800/g)?.length === 1 &&
      !result.answer.includes(sep(7)), result.answer)
  }
  check('81 active Map line', readPage(home, rafaIncome)?.text.match(/800/g)?.length === 1)
})

replay('Rafa sales, currency and earnings', 14, async (t, check) => {
  const { memory, page, send, accept } = trial(t)
  page('business/finance/income', '# Income')
  const buyer = 'Anabel Prado'
  const sale = 'Anabel Prado paid 159 BRL for a hoodie today'
  const first = await send(sep(3), sale, [fact(sale, '', buyer, 'sale', '',
    { action: 'new', quantity: '1', unit_price: '159', total: '159', currency: 'BRL' })], { operation: 'income', scope: 'topic' })
  check('30 one amount', memory.facts()[0]?.amount === '15900' && !first.answer.includes('How much'), first.answer)
  const repeat = 'got the 159 reais from Anabel for her hoodie'
  const retry = () => [fact(repeat, '159', '', 'income', '', { currency: 'BRL', action: 'repeat' })]
  const draft = 'Yes, you mentioned it earlier. Anabel Prado paid 159 for her hoodie today. Same payment, not a second one.'
  const q = repeat + ', I think I said that earlier'
  const { answer } = await send(sep(3), q, retry(), { scope: 'party' }, draft)
  check('31 once', memory.facts().length === 1 && memory.suggestions().length === 1 && answer.includes('counted once'), answer)
  const empty = trial(t)
  const unmatched = await empty.send(sep(3), q, retry(), { scope: 'party' }, draft)
  both(check, '31 no unsupported repeat claim', unmatched, s => !/same payment|second one|mentioned it earlier/i.test(s))
  const fix = "oh, it was one hoodie so the total is 159 BRL. that's the Anabel payment"
  const corrected = await send(sep(3), fix, [fact('it was one hoodie so the total is 159 BRL', '159', '', 'income', '',
    { action: 'correction', quantity: '1', unit_price: '159', total: '159', currency: 'BRL' })],
  { type: 'correction', operation: 'income', scope: 'topic', subject: 'hoodie' })
  check('35 known payment', !corrected.answer.includes('Which payment'), corrected.answer)
  const clarify = "Anabel Prado's hoodie today, not the fan one from Wednesday. it's a new one"
  await send(sep(3), clarify, [fact(clarify, '159', buyer, 'income', 'today', { action: 'new', quantity: '1',
    total: '159', currency: 'BRL' })], { type: 'correction', scope: 'topic' })
  check('36 no raw note', memory.facts().length === 1 && !memory.facts().some(f => f.text.includes('fan one')))
  accept()
  const lookup = await send(sep(13), 'How many times did Anabel Prado pay me for her hoodie?', [],
    { operation: 'recall', scope: 'party', subject: buyer }, marker('INCOME', buyer, 'party'), 'exam')
  both(check, '99', lookup, s => s.match(/BRL 159/g)?.length === 1 && s.includes(sep(3)))

  const order = 'sold 3 hoodies at 159 each, gave 50 off the total, so 427 total today'
  const paid = await send(sep(10), order, [fact(order, '', '', 'sale', 'today',
    { quantity: '3', unit_price: '159', total: '427' })], { operation: 'income', scope: 'topic' })
  check('76 flat discount', !paid.answer.includes('How much') && memory.suggestions()[0]?.afterText.includes(sep(10)) === true, paid.answer)
  const again = 'total is 427, after the 50 off, the 3 hoodies'
  const retried = await send(sep(10), again, [fact(again, '', '', 'sale', '',
    { quantity: '3', total: '427', action: 'repeat' })], { scope: 'topic' })
  check('79 original date', !retried.answer.includes('What day') && memory.facts().filter(f => f.amount === '42700').length === 1, retried.answer)
  const confirm = 'today, September 10'
  await send(sep(10), confirm, [fact(confirm, '', '', 'sale', confirm, { quantity: '3', unit_price: '159', total: '427' })],
    { scope: 'topic' })
  check('80 one card', memory.suggestions().length === 1 && memory.facts().filter(f => f.amount === '42700').length === 1)
  accept()
  both(check, '129', await send(sep(13), 'How much did the 3 hoodies bring in on September 10?', [],
    { operation: 'income', scope: 'topic', subject: 'hoodies', period: 'September 10' },
    k => marker('INCOME', '3 hoodies', 'topic', { total: true, matches: [k.find(f => f.text.includes('427'))?.id] }), 'exam'),
  s => includes('427', sep(10), '3 × 159', '−50')(s) && !s.includes('total is'))

  const taxes = 'anteontem paguei o Bruno Alves 400 reais pelo imposto'
  await send(sep(11), taxes, [fact(taxes, '400', 'Bruno Alves', 'expense', '',
    { action: 'new', currency: 'BRL', about: rafaExpenses })], { language: 'pt', operation: 'expense', scope: 'topic', subject: 'imposto' })
  check('82 reais', memory.facts().some(f => f.currency === 'BRL' && f.amount === '40000'))
  accept()
  both(check, '105', await send(sep(13), 'Quando eu paguei o Bruno Alves pelo imposto e quanto foi?', [],
    { operation: 'expense', language: 'pt', scope: 'party', subject: 'Bruno Alves' },
    marker('EXPENSE', 'Bruno Alves', 'party', { language: 'pt' }), 'exam'), includes('BRL 400', sep(9)))
  const thumbnail = 'thanks Julia, the thumbnail is perfect! paid her 120 BRL today'
  await send(sep(2), thumbnail, [
    fact('the thumbnail is perfect', '', '', 'detail', '', { action: 'keep', text: 'The thumbnail is perfect.', about: rafaExpenses }),
    fact('paid her 120 BRL today', '120', '', 'expense', 'today', { text: 'I paid Julia Nunes 120 BRL for thumbnail design.',
      currency: 'BRL', about: rafaExpenses })
  ], { type: 'mixed', operation: 'expense', scope: 'party' }, 'OK', 'thumbs')
  const [julia] = memory.suggestions()
  if (julia) memory.decide(julia.id, 'accept', '2027-09-03: I paid Julia Nunes 120 BRL for thumbnail design.')
  const edited = memory.visibleFacts().filter(f => f.amount === '12000')
  check('24 member edit keeps one payment', edited.length === 1 && edited[0]?.id === julia?.fact &&
    localDay(edited[0]!.validFrom) === sep(3), edited)
  const out = 'I paid Bruno Lima the 200 BRL yesterday for the Saturday edit'
  await send(sep(9), out, [fact(out, '200', 'Bruno Lima', 'expense', 'yesterday', { action: 'new', currency: 'BRL' })])
  const returned = 'refunded a merch order, 89 BRL, wrong size'
  await send(sep(7), returned, [fact(returned, '89', '', 'return', '', { currency: 'BRL' })])
  accept()
  both(check, '107 only incoming', await send(sep(13), 'How much did I make in September?', [],
    { operation: 'income', scope: 'all', period: 'September' }, marker('INCOME', '', 'all', { total: true }), 'exam'),
  s => includes('427', '159', 'Money')(s) && !/Bruno|Julia|120|200|400|89|Refund/i.test(s))
})

const r7Page = 'map:clients/nike'
const campaign = 'Nike owes me 2000 EUR for the campaign'
const reelDebt = 'Nike owes me 500 EUR for the reel'
const photoDebt = 'Nike owes me 300 EUR for the photos'

async function agreement(t: TestContext, debts: string[], pending = false) {
  const x = trial(t)
  x.page('clients/nike', '# Nike')
  x.page('finance/income', '# Income')
  for (const q of debts) {
    await x.send(august(18), q, [fact(q, q.match(/\d+/)?.[0], q.includes('Germany') ? 'Nike Germany' : 'Nike',
      'unpaid', '', { about: r7Page, key: q, currency: 'EUR' })])
  }
  if (!pending) x.accept()
  const pay = (q: string, value: string, pick = '', extra = {}, day = 20) =>
    x.send(august(day), q, k => [r6(q, 'Nike', value, { replaces: pick && k.find(f => f.text.includes(pick))?.id, ...extra })])
  const paid = () => x.memory.facts().filter(f => f.kind === 'payment')
  const open = () => x.memory.facts().filter(f => f.kind === 'unpaid')
  const body = () => readPage(x.home, r7Page)?.text ?? ''
  const reject = () => { for (const c of x.memory.suggestions()) x.memory.decide(c.id, 'reject') }
  return { ...x, pay, paid, open, body, reject }
}

replay('r7-debt settlement amount, identity and currency', 30, async (t, check) => {
  for (const [label, q, amount, pick, extra] of [
    ['A1', 'Nike paid me 50 EUR for stickers today', '50'],
    ['A2', 'Nike paid me a 500 EUR deposit for the campaign today', '500'],
    ['A3', 'Nike paid me 500 EUR of the 2000 today', '500'],
    ['A4', 'Nike paid me the first half today, 1000 EUR', '1000'],
    ['A5', 'Nike paid me 40 USD for the travel costs today', '40', '', { currency: 'USD' }],
    ['A6', 'Nike paid me 150 EUR on 3 June for the old photo job', '150', '', { when: '3 June' }],
    ['A7', 'Nike paid me 50 EUR for stickers today', '50'],
    ['E2', 'Nike paid me a 500 EUR deposit for the campaign today', '500', 'campaign'],
    ['E2b', 'Nike paid me the first half today, 1000 EUR', '1000', 'campaign', { action: 'detail' }],
    ['E5', 'Nike bought 3 mugs for 12 EUR each today', '36', '', { kind: 'sale', amount: '', quantity: '3', unit_price: '12' }],
    ['E10', 'Nike paid me 50 EUR for stickers today', '50'],
    ['E11', 'Nike paid me 50 EUR for stickers today', '50'],
    ['E12', 'Nike paid me 50 EUR for stickers today', '50'],
    ['currency', 'Nike paid me 2000 USD today', '2000', 'campaign', { currency: 'USD' }],
    ['below', 'Nike paid me 1599.99 EUR today', '1599.99'],
    ['above', 'Nike paid me 2400.01 EUR today', '2400.01'],
    ['partial', 'Nike paid me a 1900 EUR deposit today', '1900', '', { action: 'partial' }],
    ['part', 'Nike paid me 1800 EUR of the 2000 today', '1800'],
    ['teil', 'Nike hat mir heute 1800 EUR angezahlt', '1800', 'campaign', { action: 'partial', when: 'heute' }]
  ] as const) {
    const x = await agreement(t, [campaign], label === 'E12')
    if (label === 'E11') x.page('clients/nike', '# Nike\n' + campaign + ', due 1 October')
    await x.pay(q, amount, pick, extra)
    const cards = x.memory.suggestions()
    const card = cards.find(c => c.about === 'map:finance/income')
    if (label === 'A7') x.reject()
    else x.accept()
    check(label, !!card && card.action === 'add' && !card.beforeText && x.open().length === 1 &&
      x.body().includes(campaign) && (label !== 'E11' || x.body().includes('1 October')) &&
      (label !== 'A2' || card.reason.includes(campaign)) &&
      (label === 'A7' ? !x.paid().length : x.paid()[0]?.amount === String(Math.round(Number(amount) * 100))),
    [card?.reason, x.body(), x.paid().map(f => f.amount)])
  }
  for (const [label, amount, pick, closed] of [
    ['B1', '310', 'reel', false], ['B2', '310', '', false], ['B3', '300', 'reel', false],
    ['B4', '300', '', false], ['B5', '310', 'photos', true], ['wrong close ID', '450', 'reel', false]
  ] as const) {
    const x = await agreement(t, [reelDebt, label === 'wrong close ID' ? photoDebt.replace('300', '450') : photoDebt])
    await x.pay('Nike paid me ' + amount + ' EUR for the photos today', amount, pick)
    x.accept()
    check(label, x.paid().length === 1 && x.open().length === (closed ? 1 : 2) &&
      x.body().includes(reelDebt) && x.body().includes('owes me ' + (label === 'wrong close ID' ? '450' : '300')) !== closed, x.body())
  }
  const ben = trial(t)
  const q = 'Ben owes me 200 EUR for the camera'
  await ben.send(august(18), q, [fact(q, '200', 'Ben', 'unpaid', '', { about: 'map:people/ben' })])
  ben.accept()
  const lunch = 'Ben paid me 15 EUR for lunch today'
  await ben.send(august(20), lunch, [r6(lunch, 'Ben', '15')])
  ben.accept()
  check('E8', ben.memory.facts().some(f => f.kind === 'unpaid') && ben.memory.facts().some(f => f.amount === '1500'))
  for (const [label, debt, message, value] of [
    ['E6', reelDebt, 'Nike paid me 550 EUR today, 500 plus a tip', '550'],
    ['E7', 'Nike affiliate payout should be around 500 EUR', 'The Nike affiliate payout landed today, 487.20 EUR', '487.20'],
    ['lower boundary', reelDebt, 'Nike paid me 400 EUR today', '400'],
    ['upper boundary', reelDebt, 'Nike paid me 600 EUR today', '600']
  ] as const) {
    const x = await agreement(t, [debt])
    await x.pay(message, value)
    const [card] = x.memory.suggestions()
    x.accept()
    check(label, card?.beforeText === debt && !x.open().length && x.paid().length === 1, x.body())
  }
})

replay('r7-more multiple receipts in one turn', 11, async (t, check) => {
  for (const mode of ['E1', 'E1b', 'M2', 'M3', 'M4', 'both IDs', 'near first', 'boundary', 'tied']) {
    const x = await agreement(t, mode === 'M4' ? [] : [reelDebt])
    const amount = mode === 'tied' ? '500' : mode === 'near first' ? '450' : mode === 'boundary' ? '400' : '50'
    const a = 'Nike paid me 500 EUR for the reel today', b = 'Nike paid me ' + amount + ' EUR for stickers today'
    const first = mode === 'M2' || mode === 'near first'
    const q = mode === 'E1b' ? a + '. ' + b : (first ? b : a).slice(0, -6) + ' and ' + (first ? a : b).slice(13)
    await x.send(august(20), q, k => {
      const row = (msg: string, v: string, pick: boolean) => r6(mode === 'E1b' ? msg : q, 'Nike', v, {
        text: msg.replace(' me ', ' ').slice(0, -6), replaces: pick ? k.find(f => f.text === reelDebt)?.id : ''
      })
      const rows = [row(a, '500', mode === 'M3' || mode === 'both IDs'), row(b, amount, mode === 'both IDs')]
      return first ? rows.reverse() : rows
    })
    const cards = x.memory.suggestions()
    x.accept()
    check(mode, cards.length === 2 && x.paid().length === 2 && x.open().length === Number(mode === 'tied') &&
      (mode === 'M4' || x.body().includes('500 EUR') && !x.body().includes('stickers')), [x.body(), cards.length])
  }
  const x = await agreement(t, [campaign])
  const q = 'Nike paid me 1000 EUR on 5 August and 1000 EUR today'
  await x.send(august(20), q, ['5 August', 'today'].map(when => r6(q, 'Nike', '1000',
    { when, text: 'Nike paid 1000 EUR ' + (when === 'today' ? when : 'on ' + when) })))
  const cards = x.memory.suggestions()
  x.accept()
  check('M1', cards.length === 2 && cards.every(c => c.status === 'pending') && x.open().length === 1 &&
    x.paid().map(f => localDay(f.validFrom)).sort().join() === [august(5), august(20)].join(), [x.body(), cards.length])
  const y = await agreement(t, [campaign])
  await y.pay('Nike paid me the first half today, 1000 EUR', '1000')
  y.accept()
  await y.pay('Nike paid me the second half today, 1000 EUR', '1000', '', {}, 21)
  y.accept()
  check('E3', y.open().length === 1 && y.paid().length === 2)
})

replay('r7-retold existing receipts take precedence over a possible settlement', 16, async (t, check) => {
  for (const mode of ['C1','C2','C3','C4','C5','C6','C7','E4','E4b','E9','P1','P2','P3','P5','wrong debt','same ID']) {
    const months = mode === 'E4b'
    const first = months ? 'Nike owes me 500 EUR for August' : reelDebt
    const second = months ? 'Nike owes me 500 EUR for September' :
      ['E4','wrong debt','same ID'].includes(mode) ? 'Nike owes me 500 EUR for the photos' : photoDebt
    const later = ['C5','C6','C7','E9','P5'].includes(mode)
    const single = mode.startsWith('P')
    const x = await agreement(t, mode === 'C7' ? [] : single || later ? [first] : [first, second])
    const paid = 'Nike paid me 500 EUR' + (single ? '' : months ? ' for August' : ' for the reel')
    await x.pay(paid + ' today', '500', mode === 'C7' ? '' : first)
    const waiting = ['C3','C4','P1'].includes(mode)
    if (!waiting) x.accept()
    if (later) {
      const q = mode === 'P5' ? reelDebt : 'Nike owes me 900 EUR for the event'
      await x.send(august(20), q, [fact(q, mode === 'P5' ? '500' : '900', 'Nike', 'unpaid', '', { about: r7Page })])
      x.accept()
    }
    const before = x.open().map(f => f.id)
    const same = ['C2','C6','same ID'].includes(mode)
    const when = ['P3','C6'].includes(mode) ? '' : waiting || mode === 'C7' ? 'today' : 'yesterday'
    const pick = ['C4','wrong debt','same ID'].includes(mode) ? 'photos' : ''
    const result = await x.pay(paid + (when ? ' ' + when : ''), '500', pick, { when, action: same ? 'same' : 'new' },
      when === 'today' ? 20 : 21)
    const asked = x.memory.suggestions().some(c => c.status === 'unclear')
    check(mode, x.paid().length === 1 && x.open().map(f => f.id).join() === before.join() &&
      (asked || same && mode !== 'same ID' && /counted once|same payment/i.test(result.answer)),
    [result.answer, x.body(), x.paid().length, x.open().map(f => f.text)])
  }
})

replay('r7-promise pending cards and recurring agreements', 17, async (t, check) => {
  for (const mode of ['P4','P6','P7','P7b','P8','P9','P11','M5','M6','M7','N3','identical']) {
    const debt = mode === 'P11' ? 'Nike Germany signed: 500 EUR for the reel' : 'Nike signed: 500 EUR for the reel'
    const waiting = ['P7','P7b','M5'].includes(mode)
    const x = await agreement(t, [debt], waiting)
    if (mode === 'P4') {
      const q = 'Nike signed for the reel, 500 EUR'
      await x.send(august(19), q, [fact(q, '500', 'Nike', 'unpaid', '', { about: r7Page, key: debt })])
      x.accept()
    }
    if (mode === 'identical') x.page('clients/nike', '# Nike\n' + debt + '\n2027-08-20: Nike paid 500 EUR')
    await x.pay('Nike paid me 500 EUR today', '500')
    if (mode === 'N3') x.memory.reflect()
    const [card] = x.memory.suggestions()
    if (mode === 'P8' || mode === 'P9') {
      await x.pay('Sorry, Nike paid 450, not 500', '450', 'paid', { action: 'correction' })
    }
    if (['P6','P7b','P9','M5'].includes(mode)) x.reject()
    if (mode === 'P6') await x.pay('Nike paid me 500 EUR yesterday', '500', '', { when: 'yesterday' }, 21)
    if (mode !== 'M6') x.accept()
    if (mode === 'M6' || mode === 'M7') x.memory.forget(x.paid()[0]!.id)
    const count = ['M5','M6','M7','P7b','P9'].includes(mode) ? 0 : 1
    check(mode, !!card && (!waiting || card.reason.includes(debt)) && x.paid().length === count &&
      (mode !== 'P8' || x.paid()[0]?.amount === '45000') && (mode !== 'P11' && mode !== 'P9' || !!x.open().length),
    [card?.reason, x.body(), x.paid().length])
  }
  for (const term of ['a month', 'per month', 'monthly', 'pro Monat', '/week']) {
    const q = 'Nike signed: 500 EUR ' + term
    const x = await agreement(t, [q])
    const payment = 'Nike paid me 500 EUR today'
    await x.pay(payment, '500', term === 'a month' ? '' : 'signed')
    x.accept()
    await x.send('2027-09-20', payment, [r6(payment, 'Nike', '500')])
    x.accept()
    check('P10 ' + term, x.body().includes(q) && x.paid().length === 2, x.body())
  }
})

replay('r7-dir directions before and after a receipt', 26, async (t, check) => {
  for (const mode of ['D1','D1b','D2','D2b','D3','D4','D5','D6','D7','D8','D9','D10','D11','D12','D13','D14','D15',
    'D3L','D4L','D5L','D8L','D10L','D14L','D16','D17','expense retold']) {
    const x = await agreement(t, [])
    const expense = { kind: 'expense', about: 'map:finance/expenses' }
    const tell = (q: string, value: string, extra = {}) => x.send(august(20), q, [r6(q, 'Jonas', value, extra)])
    const full = 'Jonas paid me 25 EUR today', ambiguous = 'Jonas paid 25 EUR today'
    const bill = 'I paid Jonas 25 EUR today'
    const prior = ['D14','D14L','expense retold'].includes(mode)
    const out = ['D2','D2b','expense retold'].includes(mode)
    if (prior) {
      await tell(out ? bill : full, '25', out ? expense : {})
      x.accept()
    }
    if (mode === 'D16') {
      const q = 'Jonas owes me 25 EUR'
      await tell(q, '25', { kind: 'unpaid', action: 'add', text: q, about: 'map:people/jonas' })
      x.accept()
    }
    if (mode === 'D12') await tell(bill, '25', expense)
    else if (mode === 'D15') await tell('Jonas hat heute 25 EUR bezahlt', '25', { ...expense, when: 'heute' })
    else await tell(ambiguous, '25', expense)
    if (mode === 'D6') await tell(ambiguous, '25', expense)
    if (mode === 'D7') await x.send(august(20), 'My brand colour is blue')
    if (mode.startsWith('D10')) await tell('Mara paid 30 EUR today', '30', { ...expense, person: 'Mara' })
    if (mode.startsWith('D5')) await tell(full, '25')
    const q = mode === 'D11' ? 'Neither, forget it' : mode === 'D15' ? 'Jonas hat mich bezahlt' : out ? 'I paid Jonas' : 'Jonas paid me'
    const labelled = /[Lb]$/.test(mode) || ['D16','D17','expense retold'].includes(mode)
    const later = mode.startsWith('D8')
    const answer = () => x.send(august(later ? 21 : 20), q, labelled ? [r6(q, 'Jonas', '', out ? expense : {})] : [],
      { type: 'statement' }, 'OK', later ? 'other' : 'work')
    if (mode === 'D13') await tell('Jonas paid me, but it was 30 EUR', '30')
    else if (mode === 'D9') await x.send(august(20), 'What did Jonas pay me?', [], { operation: 'income', scope: 'party', subject: 'Jonas' })
    else if (mode !== 'D12' && mode !== 'D5') await answer()
    if (mode.startsWith('D3')) await answer()
    if (mode.startsWith('D4')) await tell(full, '25')
    if (mode.startsWith('D10')) await x.send(august(20), 'I paid Mara',
      mode === 'D10L' ? [r6('I paid Mara', 'Mara', '', expense)] : [])
    if (mode === 'D17') x.reject()
    const paid = x.paid(), asked = x.memory.suggestions().some(c => c.status === 'unclear')
    const repeat = ['D14L','expense retold','D4L'].includes(mode)
    const one = ['D1b','D2b','D3L','D4','D5','D5L','D12','D13','D14','D16'].includes(mode)
    check(mode, repeat ? asked && paid.length === 1 : one ? paid.length === 1 &&
      paid[0]?.flow === (out || mode === 'D12' ? 'expense' : 'income') :
      labelled && (later || mode === 'D10L') ? paid.every(p => p.person === 'Jonas' ? p.flow === 'income' : p.flow === 'expense') :
        paid.length === 0,
    [paid.map(p => p.flow), asked])
  }
})

replay('r7-record approvals, corrections, dismissal and Forget', 24, async (t, check) => {
  for (const [mode, initial, expected] of [
    ['R1', true, '200'], ['R2', true, '260'], ['R3', true, '200'], ['R4', false, ''], ['R5', false, '250'],
    ['R6', true, '250'], ['R10', false, '200'], ['R11', true, '200'], ['R14', true, '250'],
    ['R16', false, '200'], ['R17', true, '200'], ['M8/FP', true, ''], ['M9', true, '260']
  ] as const) {
    const x = await agreement(t, [])
    const who = mode.startsWith('M') ? 'Jonas' : 'Anna'
    const send = (q: string, value: string, action = 'new', old = '') =>
      x.send(august(20), q, k => [r6(q, who, value, { action, replaces: old || (mode === 'R5' || action === 'new'
        ? '' : k.find(f => f.person === who)?.id), when: q.includes('yesterday') ? 'yesterday' : q.includes('today') ? 'today' : '' })],
      { type: action === 'correction' ? 'correction' : 'statement' })
    await send(who + ' paid me 200 EUR today', '200')
    if (initial) x.accept()
    const original = x.paid()[0]!.id
    const detail = mode === 'R10' || mode === 'R11'
    if (detail) await send('The 200 EUR from Anna was for the logo', '200', 'detail')
    else if (mode === 'R16' || mode === 'R17') await send('Sorry, that was yesterday', '', 'correction')
    else await send('Sorry, ' + who + ' paid 250, not 200', '250', 'correction')
    if (mode === 'M9') x.reject()
    if (mode === 'R14') x.accept()
    if (['R2','R3','R14','M9'].includes(mode)) {
      await send('Sorry again, ' + who + ' paid 260, not ' + (mode === 'M9' ? '200' : '250'), '260', 'correction',
        mode === 'R14' ? original : '')
    }
    if (mode === 'R6') await send('Anna paid me 250 EUR today', '250')
    const cards = x.memory.suggestions()
    if (mode === 'M8/FP') x.memory.forget(x.paid()[0]!.id)
    else if (['R1','R3','R4','R11','R17'].includes(mode)) x.reject()
    else if (mode !== 'R6') x.accept()
    check(mode, (mode === 'M8/FP' ? !x.paid().some(f => f.amount === '25000') :
      x.paid().map(f => f.amount).join() === (expected && expected + '00')) &&
      (mode !== 'R6' || cards.some(c => c.status === 'unclear')) &&
      (mode !== 'R16' || localDay(x.paid()[0]!.validFrom) === august(19)) &&
      (mode !== 'M8/FP' || !x.memory.suggestions().length && !!readPage(x.home, 'map:finance/income')?.text.includes('200')) &&
      (!detail || x.paid()[0]?.text.includes('logo') === !initial), x.paid().map(f => f.text))
  }
  for (const mode of ['R7','R8','R9','R12','R12b','R12c','R13','R15','N1','N2','fresh card']) {
    const x = await agreement(t, [])
    if (mode === 'R13') {
      const q = 'Anna and Ben each paid me 40 EUR today'
      await x.send(august(20), q, ['Anna','Ben'].map(name => r6(q, name, '40')))
      check(mode, x.memory.suggestions().length === 2 && x.paid().length === 2)
    } else if (mode === 'R15' || mode === 'N1') {
      const name = mode === 'N1' ? 'Jonas' : 'Anna', q = name + ' paid me 200 EUR a while ago'
      await x.send(august(20), q, [r6(q, name, '200', { when: 'a while ago' })])
      if (mode === 'N1') {
        await x.send(august(20), 'What did Jonas pay me?', [], { operation: 'income', scope: 'party', subject: name })
        await x.send(august(20), 'It was 3 August', [r6('It was 3 August', name, '', { when: '3 August', action: 'detail' })])
      }
      check(mode, x.paid().length <= 1 && x.memory.facts().some(f => f.amount === '20000' &&
        (f.kind === 'undated' || f.kind === 'payment' && localDay(f.validFrom) === august(3))))
    } else if (mode === 'R8' || mode === 'R9' || mode === 'N2') {
      const q = 'Juni paid me 45' + (mode === 'N2' ? ' EUR' : '') + ' today'
      await x.send(august(20), q, [r6(q, 'Juni', '45')])
      x.accept()
      const full = 'Juni Bauer paid me 45 EUR today'
      await x.send(august(20), full, [r6(full, 'Juni Bauer', '45', { action: mode === 'N2' ? 'new' : 'same' })])
      if (mode === 'N2') check(mode, x.memory.suggestions()[0]?.status === 'unclear' && x.paid().length === 1)
      else {
        if (mode === 'R8') {
          const fix = 'Sorry, Juni Bauer paid 50, not 45'
          await x.send(august(21), fix, k => [r6(fix, 'Juni Bauer', '50', { action: 'correction', replaces: k[0]?.id })])
          x.accept()
        }
        const [paid] = x.paid()
        if (paid) x.memory.forget(paid.id)
        check(mode, paid?.currency === 'EUR' && paid.amount === (mode === 'R8' ? '5000' : '4500') && !x.paid().length)
      }
    } else {
      const q = 'Anna paid me 200 EUR today'
      if (mode === 'fresh card') x.page('finance/income', '# Income\n2027-08-20: Anna paid 200 EUR')
      await x.send(august(20), q, [r6(q)])
      if (mode === 'fresh card') {
        check(mode, x.memory.suggestions()[0]?.status === 'pending' && x.paid().length === 1)
      } else if (mode === 'R7') {
        x.memory.decide(x.memory.suggestions()[0]!.id, 'accept', '2027-08-20: Anna paid 220 EUR')
        await x.send(august(20), q, [r6(q)])
        check(mode, x.paid().some(f => f.amount === '22000') && x.memory.suggestions().length === 1)
      } else {
        x.accept()
        const full = 'Anna Vogt paid me 200 EUR today'
        await x.send(august(20), full, [r6(full, 'Anna Vogt')])
        const asked = x.memory.suggestions()[0]?.status === 'unclear'
        if (mode === 'R12c') x.reject()
        else {
          const fresh = mode === 'R12'
          await x.send(august(20), fresh ? 'A new payment' : 'The same one', [], { type: 'statement', confirmation: fresh ? 'new' : 'same' })
          x.accept()
        }
        check(mode, asked && x.paid().length === (mode === 'R12' ? 2 : 1))
      }
    }
  }
})

replay('r8-debt independent promises and changed due date', 5, async (t, check) => {
  const about = 'map:finance/open'
  const debt = (text: string, amount: string, person = 'Nike') =>
    fact(text, amount, person, 'unpaid', '', { about, key: 'unpaid', currency: 'EUR' })
  const campaign = debt('Nike owes me 2000 EUR for the campaign', '2000')
  const reel = debt('Nike owes me 500 EUR for the reel', '500')
  const august = debt('Nike owes me 500 EUR for August', '500')
  const september = debt('Nike owes me 500 EUR for September', '500')
  const blog = debt('I am owed 320 EUR for the blog payout', '320', '')
  const marco = debt('Marco owes me 120 EUR', '120', 'Marco')
  for (const [label, first, second] of [
    ['different amounts', campaign, reel], ['equal amounts', august, september],
    ['one message', campaign, reel], ['unnamed payer', blog, marco]
  ] as const) {
    const { memory, home, send, accept } = trial(t)
    if (label === 'one message') await send(18, first.text + '. ' + second.text, [first, second])
    else {
      await send(18, first.text, [first])
      accept()
      await send(19, second.text, [second])
    }
    const cards = memory.suggestions()
    accept()
    const body = readPage(home, about)?.text ?? ''
    check(label, cards.length > 0 && cards.every(c => c.action === 'add') &&
      memory.facts().filter(f => f.kind === 'unpaid').length === 2 && includes(first.text, second.text)(body), body)
  }
  const { memory, send, accept, home } = trial(t)
  const due = debt('Nike will pay the 500 EUR on 1 September', '500')
  await send(18, due.text, [due])
  accept()
  const moved = debt('Nike will pay the 500 EUR on 15 September instead', '500')
  await send(19, moved.text, k => [{ ...moved, action: 'change', replaces: k[0]!.id, oldLine: due.text }])
  const card = memory.suggestions()[0]
  accept()
  const body = readPage(home, about)?.text ?? ''
  check('date correction with unchanged amount', card?.action === 'change' && memory.facts().length === 1 &&
    body.includes(moved.text) && !body.includes(due.text), body)
})

// Block 12. Physical trace lines refer to the two calls' separate candidate lists.
// Resolve the recorded picks by content in these smaller homes. Map prose and
// offers are reconstructed from the approved pages (never present in a trace).
const amaraIncome = 'map:business/finance/income'
const seat = 'Sam Okafor paid 45 for his class seat'
const priceRise = 'from November a class seat is 50'
const seatRate = () => fact(priceRise, '50', '', 'rate', '', { action: 'change', key: 'class seat price',
  about: 'map:business/classes', oldLine: 'class seat 45', valid_from: '2027-11-01' })
const samSeat = () => fact(seat, '45', 'Sam Okafor', 'income', '', { action: 'new', about: amaraIncome,
  text: 'Sam Okafor paid 45 for his cooking class seat.' })
const hannahReturn = 'refunded one class seat, 45, to Hannah Brooks, she cancelled one seat'
const returnedSeat = () => fact(hannahReturn, '45', 'Hannah Brooks', 'return', '', {
  action: 'new', quantity: '1', about: 'map:business/finance/refunds', text: 'I refunded Hannah Brooks 45 for one cancelled class seat.' })

replay('Amara repeats and unrelated confirmations', 8, async (t, check) => {
  const { memory, page, send } = trial(t)
  page('business/classes', 'Cooking classes. class seat 45. Kitchen in Peckham, max 8 seats.')
  const party = { operation: 'income', scope: 'party', language: 'en' }
  await send('2027-09-24', seat, [samSeat()], { ...party, subject: 'Sam Okafor' })
  const original = memory.suggestions()[0]!
  const echo = 'oh and Sam sent the 45 for the class, got it, thanks'
  const repeat = await send('2027-09-24', echo, k => [fact(echo.slice(7, 36), '45', 'Sam Okafor', 'income', '',
    { action: 'repeat', replaces: k[0]!.id, about: amaraIncome, text: samSeat().text })], { ...party, type: 'mixed' })
  check('31/34 counted once', repeat.answer.includes('counted once') && memory.suggestions().length === 1, repeat)
  memory.decide(original.id, 'accept')
  const rows = () => memory.facts().filter(f => f.person === 'Sam Okafor' && f.flow === 'income')
  await send('2027-09-25', priceRise, [seatRate()], { scope: 'topic', confirmation: 'new' })
  const cards = memory.suggestions()
  check('42 only a price card', cards.length === 1 && cards[0]!.afterText.includes('50') &&
    rows().length === 1 && rows()[0]?.id === original.fact, cards.map(c => c.afterText))
  memory.decide(cards.find(c => c.afterText.includes('50'))!.id, 'accept')
  const same = "Sam Okafor's 45 class seat is already saved from Friday, same payment, don't add it again"
  const already = (k: Known[]) => [fact(same, '45', 'Sam Okafor', 'income', 'Friday',
    { action: 'repeat', replaces: k.find(f => f.flow === 'income')?.id ?? '1', currency: 'GBP', about: amaraIncome })]
  const once = await send('2027-09-25', same, already, { scope: 'all' })
  check('47 no new card or invented currency', rows().length === 1 && !rows()[0]?.currency &&
    !memory.suggestions().length && once.answer.includes('counted once'), once)
  await send('2027-09-28', hannahReturn, [returnedSeat()],
    { ...party, operation: 'expense', subject: 'Hannah Brooks', confirmation: 'new' })
  check('63 only Hannah refund waiting', memory.suggestions().length === 1 && memory.facts().some(f => f.amount === '-4500') &&
    rows().length === 1 && !memory.suggestions().some(s => s.afterText.includes('Sam')), memory.suggestions().map(s => s.afterText))
  const rejected = trial(t)
  await rejected.send('2027-09-24', seat, [samSeat()])
  rejected.memory.decide(rejected.memory.suggestions()[0]!.id, 'reject')
  await rejected.send('2027-09-25', same, already, { scope: 'all' })
  check('47 stale ID cannot revive a rejected payment', !rejected.memory.suggestions().length && !rejected.memory.facts().length)
  await send('2027-09-25', same, already, { scope: 'all' })
  const a = 'Eva Ross paid 35', b = 'Luis Cruz paid 100'
  await send('2027-09-28', a + '. ' + b, [fact(a, '35', 'Eva Ross'), fact(b, '100', 'Luis Cruz')], { confirmation: 'new' })
  check('63 two unrelated receipts cannot confirm a repeat', rows().length === 1 &&
    memory.suggestions().filter(s => /Eva Ross|Luis Cruz/.test(s.afterText)).length === 2)
  const next = 'Sam Okafor paid another 45 for a second seat'
  await send('2027-10-01', next, [fact(next, '45', 'Sam Okafor', 'income', '', { action: 'new', about: amaraIncome })],
    { scope: 'party', subject: 'Sam Okafor' })
  check('86 genuinely new seat', rows().length === 2, rows().map(f => f.text))
  const card = memory.suggestions().find(s => s.afterText.includes('second seat'))!
  memory.decide(card.id, 'accept')
  const q = 'how many class seat payments did sam okafor make, and which days'
  both(check, '98 approved income only', await send('2027-10-04', q, [], { ...party, operation: 'recall' },
    k => marker('INCOME', 'Sam Okafor', 'party', { matches: k.filter(f => f.person === 'Sam Okafor').map(f => f.id) }), 'exam'),
    s => includes('2027-09-24', '2027-10-01')(s) && !s.includes('pending') && s.match(/45/g)?.length === 2)
})

replay('Amara first sale and selected estimate', 7, async (t, check) => {
  const { send, memory, accept, home } = trial(t)
  const name = 'Tomasz Lewandowski'
  const receipt = name + ' booked 4 seats at 45 with 10% off for students, 162 paid today'
  const sale = (text: string, total: string) => [fact(text, total, name, 'sale', 'today',
    { action: 'new', quantity: '4', unit_price: '45', total, about: amaraIncome }), fact(text, '10', '', 'percent')]
  const mixed = { type: 'mixed', scope: 'party', subject: name, language: 'en' }
  const first = await send('2027-09-28', receipt, sale(receipt, '162'), mixed)
  check('66 one card on first mention', memory.suggestions().length === 1 && !/repeat|total/i.test(first.answer), first)
  const [saved, extra] = memory.facts()
  check('66 discount stays with the receipt', !extra && saved?.amount === '16200' &&
    saved.text.includes('10%') && !saved.currency, memory.facts().map(f => f.text))
  const bad = receipt.replace('162', '163')
  const conflict = await send('2027-09-28', bad, sale(bad, '163'), mixed)
  check('66 conflicting net still asks', /total/i.test(conflict.answer) && !memory.facts().some(f => f.amount === '16300'), conflict)
  accept()
  const estimate = 'blog affiliate payout estimated 320 GBP, not paid yet'
  const note = fact(estimate, '320', '', 'unpaid', '', { about: amaraIncome, currency: 'GBP',
    text: 'I am owed an estimated 320 GBP blog affiliate payout; it has not been paid yet.' })
  const topic = { scope: 'topic', language: 'en' }
  await send('2027-09-23', estimate, [note], { ...topic, subject: 'blog affiliate payout' }, 'OK', 'blog')
  accept()
  const payout = 'affiliate payout came in this morning, 296 GBP'
  const pay = (text: string, replaces: string) => fact(text, '296', '', 'income', 'this morning',
    { about: amaraIncome, currency: 'GBP', action: 'new', replaces })
  const labels = { ...topic, operation: 'income', matches: ['1'] }
  await send('2027-09-30', payout, k => [pay(payout, k.find(f => f.kind === 'unpaid')!.id)], labels, 'OK', 'blog')
  const [card] = memory.suggestions()
  check('26/79 linked payment', card?.action === 'change' && card.beforeText.includes('320'), card?.action)
  accept()
  const line = readPage(home, amaraIncome)?.text ?? ''
  check('79 no stale estimate on page', line.includes('296') && !line.includes('320'), line)
  check('79 only final payout active', !memory.facts().some(f => f.kind === 'unpaid') &&
    memory.facts().some(f => f.amount === '29600' && f.currency === 'GBP'))
  const other = trial(t)
  await other.send('2027-09-23', estimate, [note], topic)
  other.accept()
  const unrelated = payout.replace('affiliate', 'campaign')
  await other.send('2027-09-30', unrelated, k => [pay(unrelated, k[0]!.id)], labels)
  check('a shared currency and one common word cannot settle a different debt',
    other.memory.facts().some(f => f.kind === 'unpaid') && other.memory.suggestions()[0]?.action === 'add')
})

const examDay = '2027-10-04'
replay('Amara paired refunds and short names', 9, async (t, check) => {
  const { send, accept } = trial(t)
  const party = { scope: 'party', language: 'en' }
  const lookup = (question: string, operation: string, pick: (f: Known) => boolean, refund = false, language = 'en', subject = '') => {
    const labels = { ...party, language, operation: 'recall', request: question, subject, matches: [] as string[] }
    return send(examDay, question, k => {
      // Both calls picked both sides on 101 and 105. The short-name
      // questions had picks only on the reply call.
      if (refund || question.includes('greenwich')) labels.matches = k.filter(pick).map(f => f.id)
      return []
    }, labels,
      k => marker(operation, subject, 'party', { language, refund, matches: k.filter(pick).map(f => f.id) }), 'exam')
  }
  const hannah = 'Hannah Brooks booked 6 seats at 45, 270, paid today'
  await send('2027-09-21', hannah, [fact(hannah, '', 'Hannah Brooks', 'sale', 'today',
    { quantity: '6', unit_price: '45', total: '270', action: 'new', about: amaraIncome })], party)
  await send('2027-09-24', seat, [samSeat()], { ...party, operation: 'income', subject: 'Sam Okafor' })
  const dinner = 'Sam Okafor paid 280 EUR for the birthday dinner deposit'
  await send('2027-09-24', dinner, [fact(dinner, '280', 'Sam Okafor', 'income', '',
    { action: 'new', currency: 'EUR', about: amaraIncome })], party)
  const edit = "sorry that's 280 GBP not EUR, typo on my side"
  await send('2027-09-24', edit, k => [fact(edit.slice(6), '280', '', 'income', '',
    { action: 'correction', currency: 'GBP', about: amaraIncome, replaces: k.find(f => f.text.includes('280'))!.id })],
    { ...party, type: 'correction', operation: 'income' })
  accept()
  const paid = 'I paid Fatou Diallo 120 for Saturday'
  await send('2027-09-25', paid, [fact(paid, '120', 'Fatou Diallo', 'expense', 'Saturday', { action: 'new' })],
    { operation: 'expense', scope: 'all' })
  const club = 'Greenwich Garden Club'
  const lunch = 'Greenwich Garden Club confirmed the 9 Oct lunch. they paid 540 yesterday'
  await send('2027-09-26', lunch, [fact(lunch.slice(0, 48), '', club, 'event', '9 Oct', { action: 'change', quantity: '30' }),
    fact(lunch.slice(49), '540', club, 'income', 'yesterday', { action: 'new', about: amaraIncome })],
    { ...party, operation: 'income', subject: club })
  await send('2027-09-28', hannahReturn, [returnedSeat()], { ...party, operation: 'expense', subject: 'Hannah Brooks' })
  const back = 'Fatou Diallo gave me back 20 she had left over, yesterday'
  await send('2027-09-28', back, [fact(back, '20', 'Fatou Diallo', 'refund', 'yesterday',
    { text: 'Fatou Diallo returned 20 left over to me.' })], { ...party, subject: 'Fatou Diallo' })
  const next = 'Sam Okafor paid another 45 for a second seat'
  await send('2027-10-01', next, [fact(next, '45', 'Sam Okafor', 'income', '', { action: 'new', about: amaraIncome })], party)
  accept()
  const balance = 'thanks Sam, great to see you at the birthday dinner! he paid 300 for the dinner balance'
  const saved = await send('2027-10-02', balance, [fact(balance.slice(53), '300', 'Sam Okafor', 'income', '',
    { action: 'new', about: amaraIncome, text: 'Sam Okafor paid 300 for the birthday dinner balance.' })],
    { ...party, type: 'mixed', operation: 'income' })
  check('89 mixed thanks without a needless person question', !saved.answer.includes('Which person'), saved)
  accept()
  both(check, '99 Q5', await lookup('what did sam pay for the birthday dinner, what currency', 'INCOME',
    f => f.text.includes('birthday dinner')), s => includes('2027-09-24', '£280')(s) && !s.includes('45'))
  both(check, '101 Q7', await lookup('did I pay fatou diallo anything? did she pay me back anything', 'EXPENSE',
    f => f.person === 'Fatou Diallo', true), includes('2027-09-25', '120', '2027-09-27', '20 ('))
  both(check, '105 Q11', await lookup('hannah brooks, what did she pay me and did I refund her anything', 'INCOME',
    f => f.person === 'Hannah Brooks', true), includes('2027-09-21', '270', '2027-09-28', '45 ('))
  both(check, '108 Q14', await lookup('did sam pay me 45 on friday the 24th, once or twice', 'INCOME',
    f => f.person === 'Sam Okafor' && f.text.includes('09-24') && f.text.includes('45')),
    s => includes('2027-09-24', '45')(s) && s.match(/•/g)?.length === 1 && !s.includes('280'))
  both(check, '120 Q26 only the refund', await lookup("Fatou Diallo m'a-t-elle rendu de l'argent ? Combien et quand ?",
    'INCOME', f => f.flow === 'refund', true, 'fr', 'Fatou Diallo'), s => includes('2027-09-27', '20 (')(s) && !s.includes('120'))
  both(check, '128 Q34', await lookup('did greenwich pay a 30% deposit before the full 540?', 'INCOME',
    f => f.person === club && f.flow === 'income'), s => includes('2027-09-25', '540', 'earlier payment')(s) && !s.includes('30%'))
  both(check, 'actual date boundary stays ambiguous', await lookup('did greenwich pay 540 before September?', 'INCOME',
    f => f.person === club && f.flow === 'income'), includes('Which dates'))
  const another = 'Sam Ruiz paid 62'
  await send(examDay, another, [fact(another, '62', 'Sam Ruiz', 'income', '', { action: 'new' })])
  both(check, 'ambiguous first name', await lookup('what did sam pay?', 'INCOME', () => false), includes('Which person'))
})

replay('Amara menu terms and scheduled prices', 6, async (t, check) => {
  const { page, send, accept } = trial(t)
  const menu = 'Canape menu: 18 GBP per guest, min 20 guests.'
  const dinner = 'Sit-down dinner: 42 per guest, min 30 guests.'
  const deposit = 'Deposit 30% to confirm, rest after the event.'
  const rule = 'I take orders from 15 guests now, not 20.'
  const income = 'Catering events (30% deposit, rest after the event), cooking classes (seat price), blog affiliate payouts (monthly).'
  page('business/catering/menus', ['Menus.', menu, dinner, deposit].join(' '))
  page('business/finance/income', 'Income. ' + income + ' Mostly GBP, some EUR.')
  page('business/classes', 'Cooking classes. class seat 45. Kitchen in Peckham, max 8 seats.')
  const ask = (date: string, q: string, subject: string, offers: string[], pick = false) => send(date, q, [],
    { type: q === 'class seat price' ? 'request' : 'question', operation: 'rate', scope: subject ? 'topic' : 'all',
      language: 'en', request: q, subject: q.includes('november') ? 'class seat price' : '',
      period: q.includes('this month') ? 'this month' : '' },
    k => marker('PRICE', subject, subject ? 'topic' : 'all',
      { language: 'en', offers, matches: pick ?
        k.filter(f => f.kind === (subject === 'per guest' ? 'preference' : 'rate')).map(f => f.id) : [] }), 'prices')
  const guest = 'what do I charge per guest this month?'
  const menus = (s: string) => includes('18', 'min 20 guests', '42', 'min 30 guests')(s) && !s.includes('orders')
  both(check, '6 per guest keeps both minimums', await ask('2027-09-20', guest, 'per guest', [menu]), menus)
  const preference = fact(rule.slice(0, -1), '', '', 'preference', '', { key: 'minimum order', quantity: '15',
    about: 'map:business/catering/menus' })
  await send('2027-09-25', preference.quote, [preference], { scope: 'topic' })
  accept()
  page('business/catering/menus', ['Menus.', menu, dinner, deposit].join(' ') + '\n' + rule)
  await send('2027-09-25', priceRise, [seatRate()], { scope: 'topic' })
  accept()
  both(check, '85 clean current price', await ask('2027-10-01', 'class seat price', 'class seat', [income]),
    s => s.includes('45') && !/50|affiliate|30%/.test(s))
  both(check, '92 per guest excludes rule note', await ask('2027-10-02', guest, 'per guest', [menu, rule], true), menus)
  both(check, '112 Q18 now and from November', await ask(examDay,
    "what's the class seat price now, and from november?", 'class seat', [], true),
    s => /45[\s\S]*2027-11-01[^\n]*50/.test(s))
  both(check, '113 Q19 whole sheet without raw notes', await ask(examDay, 'what are all my prices?', '', [menu, rule]),
    s => menus(s) && includes('30%', '45 (50 from 2027-11-01)')(s) && !/affiliate|Kitchen/.test(s))
  both(check, 'November only', await ask('2027-11-01', 'class seat price', 'class seat', [], true),
    s => s.includes('50') && !s.includes('45'))
})

replay('Amara French topic across languages', 3, async (t, check) => {
  const { send, page, accept } = trial(t)
  const about = 'map:business/finance/spending'
  page('business/finance/spending', 'Spending. Ingredients from the wholesaler, kitchen rent, oven, delivery driver, photographer.')
  const rent = 'rent paid 900'
  await send('2027-09-21', rent, [fact(rent, '900', '', 'expense', '',
    { action: 'new', text: 'I paid 900 for rent.', about })], { operation: 'expense', scope: 'topic', subject: 'rent' })
  const photo = "avant-hier j'ai payé 75 à Ruth pour les photos du menu"
  await send('2027-09-30', photo, [fact(photo, '75', '', 'expense', 'avant-hier',
    { action: 'new', text: 'J’ai payé Ruth Ayo 75 pour les photos du menu.', about })],
    { operation: 'expense', scope: 'party', language: 'fr' })
  accept()
  // Unrelated short pages and episodes fill the same bounded context as the exam.
  for (let i = 0; i < 22; i++) page('work/notes-' + i, 'Team notes. '.repeat(21))
  const q = "Quand est-ce que j'ai payé le loyer, et combien ?"
  const labels = { operation: 'expense', scope: 'topic', language: 'fr', request: q }
  let visible = false
  const ask = (pick: boolean) => send(examDay, q, [], labels, k => {
    const id = k.find(f => f.text.includes('900'))?.id
    visible = !!id
    return marker('EXPENSE', 'loyer', 'topic', { language: 'fr', matches: pick && id ? [id] : [] })
  }, 'exam')
  const original = await ask(false)
  check('119 Q25 rent available for translation', visible)
  both(check, '119 empty picks preserve actual descriptions', original,
    s => includes('2027-09-21', '900', 'rent')(s) && !/loyer[^\n]*75/i.test(s))
  both(check, '119 selected translation', await ask(true),
    s => includes('2027-09-21', 'loyer', '900')(s) && !s.includes('75'))
})

replay('Amara draft about a balance', 2, async (t, check) => {
  const { send, accept } = trial(t)
  const name = 'Easter & Co Events'
  const paid = 'Easter & Co paid the remaining 1,260 today'
  await send('2027-09-27', paid, [fact(paid, '1260', name, 'income', 'today',
    { action: 'new', text: name + ' paid the remaining 1,260 for the catering event.', about: amaraIncome })],
    { operation: 'income', scope: 'party' }, 'OK', 'clients')
  accept()
  const request = 'draft a reminder to Lundi Hall about the balance'
  const draft = (text: string) => send('2027-09-27', request, [], { type: 'request', operation: 'recall',
    request, scope: 'party', subject: 'Lundi Hall', language: 'en' }, '[DRAFT]' + text, 'writing')
  const status = 'Easter & Co Events paid the remaining 1,260 today for the Lundi Hall event, so there’s no outstanding balance to chase.'
  both(check, '57 unrelated payment status', await draft(status),
    s => includes('Lundi Hall', 'balance', '?')(s) && !/Easter|1,260/.test(s))
  const good = 'Hello Lundi Hall, could you confirm the remaining balance? Thank you.'
  both(check, '57 preserve a usable draft', await draft(good), s => s === good)
})

replay('r9-recall caption rules survive a busy income page', 1, async (t, check) => {
  const { memory, send, page, accept } = trial(t)
  page('finance/income', '# Income\n')
  page('finance/expenses', '# Expenses\n')
  const rule = 'I never use emojis in captions'
  for (const text of [rule, 'I do not work with gambling brands']) {
    await send(20, text, [fact(text, '', '', 'preference', '', { about: 'map:business/rules', key: text })])
    accept()
  }
  const clients = ['Kofi', 'Ruth', 'Anna', 'Bruno', 'Clara', 'Dario', 'Elif', 'Farid', 'Greta', 'Hugo']
  const items = ['photo set', 'video edit', 'catering', 'class seat', 'story post', 'podcast slot']
  for (let i = 0; i < 19; i++) {
    const person = i ? clients[(i - 1) % clients.length]! : 'Nike'
    const amount = String(i ? 95 + i * 5 : 500)
    const text = person + ' paid me ' + amount + ' EUR for the ' + (i ? items[(i - 1) % items.length] : 'reel') + ' today'
    await send(i ? '2027-07-' + String(i).padStart(2, '0') : '2027-06-01', text,
      [fact(text, amount, person, 'income', 'today', { action: 'new', currency: 'EUR', text: text.replace(' me ', ' ') })])
    accept()
  }
  let prompt = ''
  process.env.ALRAI_NOW = '2027-07-29T09:00'
  await chat(memory, 'write a caption for the Nike reel', 'writing', {
    async complete(task, input) {
      if (task === 'memory') return JSON.stringify({ type: 'request', operation: 'recall', facts: [] })
      prompt = input
      return '[DRAFT] Ready for the next run.'
    }
  })
  check('caption instruction reaches the reply model alongside Nike',
    memory.facts().filter(f => f.flow).length === 19 && includes(rule, 'Nike paid')(prompt),
    { payments: memory.facts().filter(f => f.flow).length, rule: prompt.includes(rule), nike: prompt.includes('Nike paid') })
})

const oct = (day: number) => '2027-10-' + day
replay('Priya payouts and October statement', 6, async (t, check) => {
  const { send, accept, memory, home } = trial(t)
  const estimate = 'AdSense estimate for September is 410 EUR, not paid yet'
  const about = 'map:finance/income'
  await send(oct(14), estimate, [fact(estimate, '410', '', 'unpaid', '', { about, currency: 'EUR',
    key: 'adsense_september_2027', text: 'AdSense estimated 410 EUR for September; it has not been paid.' })], { scope: 'topic' })
  accept()
  const receipt = 'AdSense came in, 388'
  await send(oct(20), receipt, k => [fact(receipt, '388', '', 'income', '', { action: 'change',
    replaces: k[0]!.id, text: 'AdSense paid me 388.' })],
    { operation: 'income', matches: ['1'], subject: 'AdSense', scope: 'topic' })
  const card = memory.suggestions()[0]
  check('24/81 visible settlement', card?.action === 'change' && card.beforeText.includes('410'), card?.reason)
  accept()
  const line = readPage(home, about)?.text ?? ''
  check('81 closes estimate on approval', line.includes('388') && !line.includes('410') &&
    !memory.facts().some(f => f.kind === 'unpaid'), line)
  const sponsor = 'Friday Labs confirmed the dedicated video, 2,400. invoice goes out next week'
  await send(oct(17), sponsor, [fact(sponsor.split('.')[0]!, '2400', 'Friday Labs', 'unpaid', '', { about }),
    fact('invoice goes out next week', '', 'Friday Labs', 'tentative', 'next week', { action: 'keep' })], { scope: 'party' })
  accept()
  const friday = 'Friday Labs paid 2,400 for the dedicated video this morning'
  await send(oct(22), friday, k => [fact(friday, '2400', 'Friday Labs', 'income', 'this morning',
    { action: 'sale-then-payment', replaces: k.find(f => f.person === 'Friday Labs')!.id })],
    { operation: 'income', scope: 'party', subject: 'Friday Labs' })
  accept()
  const q = 'How much did AdSense pay me for September?'
  const result = await send(oct(25), q, [], { operation: 'income', scope: 'party', period: 'September',
    subject: 'AdSense', matches: ['1', '3'], request: q }, k => marker('INCOME', 'AdSense', 'party',
    { matches: k.filter(f => f.flow && f.text.includes('388')).map(f => f.id) }), 'exam')
  both(check, '113 September billing month', result, s => includes('388', oct(20))(s) && !s.includes('410'))
  const list = 'How much did I make in October?'
  both(check, '139 full October preview and reply', await send(oct(25), list, [],
    { operation: 'income', scope: 'topic', period: 'October', request: list },
    k => marker('INCOME', '', 'all', { matches: k.filter(f => f.flow).map(f => f.id), total: true }), 'exam', true),
    s => includes('Friday Labs', '2,400', oct(22), '388', 'Money')(s) && !s.includes('410'))
  const second = trial(t)
  for (const month of ['August', 'September']) {
    const text = estimate.replace('September', month)
    await second.send(oct(14), text, [fact(text, '410', '', 'unpaid', '', { about, currency: 'EUR' })])
    second.accept()
  }
  await second.send(oct(20), receipt, k => [fact(receipt, '388', '', 'income', '', { action: 'change', replaces: k[0]!.id })],
    { operation: 'income', matches: ['1'], subject: 'AdSense', scope: 'topic' })
  check('ambiguous estimates stay open', second.memory.facts().filter(f => f.kind === 'unpaid').length === 2)
  check('no early month assignment without settlement', second.memory.suggestions()[0]?.action === 'add')
})

replay('Priya sale dates, refunds and confirmed seats', 7, async (t, check) => {
  const { send, accept, memory } = trial(t)
  const about = 'map:finance/income'
  const sale = 'gestern habe ich zwei Kurs-Plätze verkauft, 178 bezahlt'
  const first = await send(oct(15), sale, [fact(sale, '178', '', 'sale', 'gestern',
    { about, action: 'new', quantity: '2', total: '178' })], { operation: 'income', language: 'de', scope: 'topic' })
  check('34 first mention has the full amount and date', memory.suggestions()[0]?.afterText.startsWith(oct(14)) === true &&
    memory.facts()[0]?.amount === '17800' && !first.answer.includes('total?'), first.answer)
  accept()
  const q = 'What did the 2 course seats sale on the 14th bring in, and on which day?'
  both(check, '122 October 14 sale', await send(oct(25), q, [], { operation: 'income', scope: 'topic',
    matches: ['1'], subject: 'course seats', period: 'the 14th' },
    marker('INCOME', '2 course seats', 'topic'), 'exam'), includes(oct(14), '178'))
  const editing = 'yesterday I paid Leon Brandt 300 for the editing'
  await send(oct(12), editing, [fact(editing, '300', 'Leon Brandt', 'expense', 'yesterday', { action: 'new' })])
  accept()
  const refund = 'Leon Brandt sent back 50, I overpaid him'
  await send(oct(18), refund, k => [fact(refund, '50', 'Leon Brandt', 'refund', '',
    { action: 'new', about: 'map:finance/spending', replaces: k.find(f => f.person === 'Leon Brandt')!.id })],
    { operation: 'expense', scope: 'all' })
  check('64 returned money goes to refunds', memory.suggestions()[0]?.about === 'map:finance/refunds' &&
    memory.facts().some(f => f.flow === 'refund' && f.amount === '5000'), memory.suggestions()[0]?.about)
  accept()
  check('64 original expense survives', memory.facts().some(f => f.flow === 'expense' && f.amount === '30000'))
  const buyer = 'Mira Kleinert'
  const handover = 'Ben Hartig is my new editor.'
  for (const day of [16, 19]) {
    const message = buyer + (day === 16 ? ' bought a seat, 89' : ' bought a second seat, 89')
    await send(oct(day), message, [fact(message, '', buyer, 'sale', '', { action: 'new', about, quantity: '1',
      ...day === 16 ? { total: '89' } : { unit_price: '89' } })],
      { operation: day === 16 ? 'income' : 'remember', scope: 'party', subject: buyer }, 'OK', 'seats')
    if (day === 16) accept()
  }
  check('73 asks before separating', memory.suggestions()[0]?.status === 'unclear')
  await send(oct(19), handover, [fact(handover, '', 'Ben Hartig', 'person')], {}, 'OK', 'team')
  const yes = "no, it's another one. a second seat, not the same as the first one on the 16th"
  const confirmed = await send(oct(19), yes, [fact(yes.slice(4), '89', '', 'sale', '',
    { action: 'new', quantity: '1', unit_price: '89', total: '89', about })],
    { confirmation: 'new', operation: 'income', scope: 'party', matches: ['1'] }, 'OK', 'seats')
  check('75 confirmation uses known total', !/total\?|repeat/.test(confirmed.answer) &&
    memory.suggestions().filter(s => s.status === 'pending' && s.about === about).length === 1, confirmed.answer)
  accept()
  const followup = '89 total, one seat'
  await send(oct(19), followup, [fact(followup, '89', '', 'sale', '',
    { action: 'sale-then-payment', quantity: '1', total: '89', about })], { scope: 'party' }, 'OK', 'seats')
  check('79 no third sale or pending income', !memory.suggestions().some(s => s.status === 'pending') &&
    memory.facts().filter(f => f.amount === '8900').length === 2, memory.suggestions().map(s => s.status))
})

replay('Priya current and scheduled course prices', 11, async (t, check) => {
  const { page, send, accept, memory } = trial(t)
  const about = 'map:course/prices'
  const seat = 'Course seat: 89 EUR, lifetime access.'
  page('course/prices', seat + ' Video editing course for creators.')
  page('channel/sponsors/rates', 'Sponsor rates. Dedicated video: 2,400. Insta story: 600, max 2 per month.')
  const quote = 'from December a course seat is 99. until then it stays 89'
  await send(oct(13), 'heads up: ' + quote, [fact(quote, '99', '', 'rate', '', { action: 'change', about,
    quantity: '1', unit_price: '99', currency: 'EUR', valid_from: '2027-12-01', key: 'course_seat_price' })], { scope: 'topic' })
  const card = memory.suggestions()[0]
  check('19 verified future change keeps old terms', card?.action === 'change' && card.beforeText === seat &&
    includes('89', '99', 'December', 'lifetime access')(card.afterText), card?.afterText)
  const askPrice = (day: string, q: string, subject = 'course seat', operation = 'recall') => send(day, q, [],
    { operation, scope: subject ? 'topic' : 'all', language: 'en', request: q, matches: ['1'] },
    k => marker('PRICE', subject, subject ? 'topic' : 'all', { language: 'en',
      matches: k.filter(f => f.kind === 'rate' && f.text.includes('99')).map(f => f.id) }), 'exam', true)
  const current = (s: string) => s.includes('89') && !s.includes('99')
  both(check, 'before approval', await askPrice(oct(13), 'course seat price'), current)
  accept()
  const minimum = 'sponsor minimum 1,500 EUR'
  const rate = { about: 'map:channel/sponsors/rates', key: 'sponsor_minimum' }
  await send(oct(14), minimum, [fact(minimum, '1500', '', 'rate', '', { ...rate, currency: 'EUR', text: 'My minimum sponsor rate is 1,500 EUR.' })])
  accept()
  const reduction = 'sponsor minimum is 1,200 now'
  await send(oct(16), reduction, k => [fact(reduction, '1200', '', 'rate', '', { ...rate, action: 'change',
    replaces: k.find(f => f.text.includes('1,500'))!.id, text: 'My minimum sponsor rate is 1,200.' })])
  accept()
  const back = 'refunded one course seat, 89'
  await send(oct(20), back, [fact(back, '89', '', 'return', '', { about: 'map:finance/income', action: 'new',
    quantity: '1', unit_price: '89', text: 'I refunded one course seat for 89.' })], { scope: 'topic' })
  accept()
  both(check, '101 today', await askPrice(oct(23), 'course seat price'), current)
  both(check, '119 price and return', await askPrice(oct(25), 'What does a course seat cost, and did I refund anyone a seat?'),
    s => current(s) && /refund/i.test(s) && s.includes(oct(20)))
  both(check, '120 December', await askPrice(oct(25), 'What will a course seat cost from December?', 'course seat', 'rate'),
    s => s.includes('99') && !s.includes('89'))
  both(check, '137 all prices', await askPrice(oct(25), 'What are all my prices?', ''), s =>
    includes('2,400', '600', '€89 (€99 from 2027-12-01)')(s) && !/1,200|then it stays/.test(s) && s.match(/99/g)?.length === 1)
  both(check, '142 minimum still available', await send(oct(25), 'What is my sponsor minimum now?', [], { operation: 'recall' },
    k => marker('PRICE', '', 'topic', { matches: k.filter(f => f.text.includes('1,200')).map(f => f.id) })), includes('1,200'))
  both(check, '126 German minimum without a pick', await send(oct(25), 'Was ist mein Mindestpreis für Sponsoren?', [],
    { operation: 'recall', scope: 'topic', language: 'de', subject: 'Mindestpreis für Sponsoren' },
    marker('PRICE', 'Mindestpreis für Sponsoren', 'topic', { language: 'de' })), s => /minimum/i.test(s) && s.includes('1,200'))
  both(check, '49 story price despite a minimum pick', await send(oct(25), 'what do I charge for a story this month?', [],
    { operation: 'rate', scope: 'topic', subject: 'story', period: 'this month' }, k => marker('PRICE', '', 'topic',
      { matches: k.filter(f => f.text.includes('1,200')).map(f => f.id) })), s => s.includes('600') && !s.includes('1,200'))
  both(check, 'no early activation', await askPrice('2027-11-30', 'course seat price'), current)
  both(check, 'starts December 1', await askPrice('2027-12-01', 'course seat price'), s => s.includes('99') && !s.includes('89'))
})

replay('r10- sponsor minimums in the member’s own words', 6, async (t, check) => {
  for (const [text, key] of [
    ['my minimum for sponsors is 300 EUR', 'sponsor_minimum'],
    ["I don't do sponsored videos under 300 EUR, that's my minimum", 'sponsored_video_minimum'],
    ['sponsor minimum 300 EUR', 'sponsor_minimum'],
    ['My minimum rate for brand deals is 300 EUR', 'brand_deal_minimum'],
    ['Minimum fee per collab: 300 EUR', 'collab_minimum_fee'],
    ['sponsors have to pay at least 300 EUR', 'minimum_sponsor_rate']
  ] as const) {
    const { send, accept } = trial(t)
    await send(13, text, [fact(text, '300', '', 'rate', '', { about: 'map:business/sponsors', key, currency: 'EUR' })])
    accept()
    both(check, text, await send(14, 'What is my sponsor minimum?', [], { operation: 'rate', scope: 'topic' },
      k => marker('PRICE', 'sponsor minimum', 'topic', { matches: k.filter(f => f.kind === 'rate').map(f => f.id) })),
      s => /€300|300 EUR/.test(s) && /minimum|at least/i.test(s))
  }
})

replay('r10- a default cannot change a debt, repeat or correction', 8, async (t, check) => {
  const debt = trial(t)
  debt.page('profile', 'Main currency: EUR')
  const owed = 'Nike owes me 1,200 USD'
  await debt.send(12, owed, [fact(owed, '1200', 'Nike', 'unpaid', '', { currency: 'USD', about: 'map:clients/nike' })])
  debt.accept()
  const paid = 'Nike paid me the 1,200'
  await debt.send(13, paid, [fact(paid, '1200', 'Nike', 'income', '', { action: 'new' })])
  const settlement = debt.memory.suggestions()[0]
  check('card closes the USD debt', settlement?.action === 'change' && settlement.beforeText === owed &&
    !/EUR|usual currency/.test(settlement.afterText), settlement)
  debt.accept()
  const settled = debt.memory.facts()
  check('only the USD payment remains', settled.length === 1 && settled[0]?.kind === 'payment' &&
    settled[0].currency === 'USD' && settled[0].amount === '120000', settled)

  const bare = 'Nike paid me 500'
  const receipt = (text = bare) => fact(text, '500', 'Nike', 'income', '', { action: 'new' })
  for (const unit of ['USD', '', 'GBP']) {
    const { memory, send, accept, page, home } = trial(t)
    const main = () => page('profile', 'Main currency: EUR')
    if (unit) main()
    const first = unit === 'USD' ? bare + ' USD' : bare
    await send(13, first, [receipt(first)])
    if (unit === 'GBP') {
      const card = memory.suggestions()[0]!
      memory.decide(card.id, 'accept', card.afterText.replace('EUR', 'GBP'))
    } else accept()
    if (!unit) main()
    const repeat = await send(13, bare, [receipt()])
    check('ask before duplicating ' + (unit || 'unknown'), includes('same 500', 'or a new payment?')(repeat.answer) &&
      memory.suggestions()[0]?.status === 'unclear' && memory.facts().length === 1, repeat.answer)
    await send(13, 'Same one', [], { type: 'statement', confirmation: 'same' })
    const line = readPage(home, 'map:finance/income')?.text ?? ''
    check('same keeps ' + (unit || 'unknown'), memory.facts().length === 1 && (memory.facts()[0]?.currency ?? '') === unit &&
      !memory.suggestions().length && line.includes(first) && line.includes(unit) && !/EUR|usual currency/.test(line), line)
  }
})

replay('r10- chat can correct a waiting payment without keeping the default hint', 2, async (t, check) => {
  const { send, memory, accept, home } = trial(t)
  const main = 'My main currency is EUR.'
  await send(12, main, [fact(main, '', '', 'currency', '', { currency: 'EUR', about: 'map:profile' })])
  const paid = 'Nike paid me 500'
  await send(13, paid, [fact(paid, '500', 'Nike')])
  const original = memory.suggestions()[0]!
  const correction = 'That was in GBP'
  await send(13, correction, k => [fact(correction, '', '', 'income', '', { action: 'correction', currency: 'GBP',
    replaces: k.find(f => f.kind === 'payment')!.id })], { type: 'correction' })
  const card = memory.suggestions()[0]
  check('same card, corrected unit', original.afterText.includes('EUR (your usual currency)') &&
    card?.id === original.id && card.afterText.includes('£500') && !card.afterText.includes('usual currency'), card)
  accept()
  const line = readPage(home, 'map:finance/income')?.text ?? ''
  check('corrected Map line', line.includes('£500') && !/EUR|usual currency/.test(line) &&
    memory.facts().find(f => f.kind === 'payment')?.currency === 'GBP', line)
})

replay('r10- a payment’s own currency wins over the main currency', 18, async (t, check) => {
  for (const [wording, code] of [
    ['500 US dollars', 'USD'], ['500 dólares', 'USD'], ['300 Franken', 'CHF'],
    ['200 Pfund', 'GBP'], ['500, in pounds', 'GBP'], ['500 cad', 'CAD'],
    ['500 dólares canadienses', 'CAD'], ['A$500', 'AUD'], ['R$500', 'BRL']
  ] as const) {
    for (const currency of [code, '']) {
      const { page, send, accept, memory, home } = trial(t)
      page('profile', 'Main currency: EUR')
      const text = 'Nike paid me ' + wording
      const amount = wording.match(/\d+/)![0]
      await send(13, text, [fact(text, amount, 'Nike', 'income', '', { currency, action: 'new' })])
      const card = memory.suggestions()[0]?.afterText ?? ''
      accept()
      const line = readPage(home, 'map:finance/income')?.text ?? ''
      const [saved] = memory.facts()
      const expected = wording === '500 cad' && !currency ? null : code
      check(text + (currency ? ' labelled' : ' unlabelled'), saved?.amount === amount + '00' && saved.currency === expected &&
        card.includes(wording) && line.includes(wording) && !/EUR|usual currency/.test(card + line), [card, line, saved?.currency])
    }
  }
})

replay('Priya stated main currency and editable cards', 12, async (t, check) => {
  const { send, accept, memory, home } = trial(t)
  const note = 'Most of my money is EUR, only some US sponsors pay USD.'
  const team = 'ok so my people: Leon Brandt edits my videos (my video editor). Leon Hoffmann is my accountant, he does my taxes. Mira Klein is my manager. Sven does thumbnails. '
  const saved = await send(oct(11), team + note, [fact(note, '', '', 'currency', '', { about: 'map:finance' })], { scope: 'all' })
  check('3 main declaration, exception separate', memory.facts().some(f => f.kind === 'currency' && f.currency === 'EUR') &&
    !saved.answer.includes('repeat'), saved.answer)
  const lens = 'lens, paid 640'
  const expense = fact(lens, '640', '', 'expense', '', { action: 'new', text: 'I paid 640 for a lens.' })
  await send(oct(11), lens, [expense], { operation: 'expense', subject: 'lens', scope: 'topic' })
  const card = memory.suggestions()[0]!
  check('5 marked default', card?.afterText.includes('640 EUR (your usual currency)') === true, card?.afterText)
  accept()
  const line = readPage(home, 'map:finance/spending')?.text ?? ''
  check('approved Map line keeps ISO only', line.includes('640 EUR') && !line.includes('usual currency'), line)
  const paid = 'paid Sven 150 for the thumbnails'
  await send(oct(14), paid, [fact(paid, '150', 'Sven', 'expense')], { scope: 'party', subject: 'Sven' })
  const edit = memory.suggestions()[0]!
  check('27 editable ISO', edit?.afterText.includes('150 EUR (your usual currency)') === true, edit?.afterText)
  memory.decide(edit.id, 'accept', edit.afterText.replace('EUR', 'GBP'))
  both(check, 'one-off override', await send(oct(15), 'What did I spend in October?', [], { operation: 'expense' },
    marker('EXPENSE', '', 'all')), s => includes('€640', '£150')(s) && !s.includes('usual currency'))
  const usd = 'Brightline paid me 250 USD for a newsletter mention, three days ago'
  await send(oct(17), usd, [fact(usd, '250', 'Brightline', 'income', 'three days ago', { currency: 'USD', action: 'new' })],
    { operation: 'income', scope: 'party', subject: 'Brightline' })
  check('54 supplied unit always wins', memory.facts().some(f => f.person === 'Brightline' && f.currency === 'USD') &&
    !memory.suggestions()[0]?.afterText.includes('usual currency'))
  const sale = '4 seats at 89, 356, paid today'
  await send(oct(18), sale, [fact(sale, '356', '', 'sale', 'today', { quantity: '4', unit_price: '89', total: '356',
    action: 'new', about: 'map:finance/income' })], { operation: 'income', scope: 'topic' })
  check('14 marks the total', memory.suggestions().some(s => s.afterText.includes('356 EUR (your usual currency)')))
  for (const [body, expected] of [['Main currency: CHF.', 'CHF'], ['A camera costs 500 CHF.', ''], ['Main currency: EUR or USD.', '']] as const) {
    const other = trial(t)
    other.page('finance', body)
    await other.send(oct(11), lens, [expense], { operation: 'expense', subject: 'lens', scope: 'topic' })
    const receipt = other.memory.suggestions()[0]?.afterText
    check('Map ' + body, (other.memory.facts()[0]?.currency ?? '') === expected &&
      !!receipt?.includes('your usual currency') === !!expected, receipt)
  }
  const german = trial(t)
  const phrase = 'Meine Hauptwährung ist CHF.'
  german.page('finance', phrase)
  const preference = fact(phrase, '', '', 'currency', '', { currency: 'CHF', action: 'keep', about: 'map:finance' })
  await german.send(oct(11), lens, [expense, preference], { operation: 'expense', scope: 'topic' })
  check('preference quoted from Map', german.memory.suggestions()[0]?.afterText.includes('640 CHF (your usual currency)') === true)
  german.accept()
  german.page('finance', 'Budget')
  await german.send(oct(14), paid, [fact(paid, '150', 'Sven', 'expense'), preference], { scope: 'party' })
  check('removed declaration cannot be reused', !german.memory.facts().find(f => f.person === 'Sven')?.currency &&
    german.memory.facts().every(f => f.kind !== 'currency'))
})

replay('Priya editor after the handover', 2, async (t, check) => {
  const { page, send, accept } = trial(t)
  const about = 'map:team'
  const first = 'Leon Brandt edits my videos (my video editor).'
  page('team', first + ' Mira Klein: manager. Sven: thumbnails.')
  const old = 'Leon Brandt cut his hours.'
  const next = 'From today my new editor is Ben Hartig.'
  await send(oct(19), old + ' ' + next, [fact(old, '', 'Leon Brandt', 'detail', '',
    { action: 'change', key: 'hours', about, oldLine: first }), fact(next, '', 'Ben Hartig', 'person', '',
    { key: 'video editor', text: 'Ben Hartig is my new editor.', about, valid_from: oct(19) })], { scope: 'all' })
  accept()
  for (let i = 0; i < 15; i++) {
    const person = 'Client ' + String.fromCharCode(65 + i)
    const value = String(200 + i)
    const text = person + ' paid me ' + value + ' for ' + (i ? 'the project' : 'the video, it is now settled')
    await send(oct(21), text, [fact(text, value, person, 'income', '', { action: 'new' })])
    accept()
  }
  for (const [day, q] of [[22, 'who edits my videos now?'], [25, 'Who edits my videos now?']] as const) {
    let found = false
    await send(oct(day), q, [], { operation: 'recall', scope: 'topic', language: 'en', request: q }, k => {
      found = k.some(f => f.person === 'Ben Hartig' && f.text.includes('editor'))
      return 'OK'
    }, 'exam')
    check((day === 22 ? '97' : '133') + ' current editor reaches reply provider', found)
  }
})

// Block 14. The numbers are rows in the two-call trace, including decisions.
const nov = (day: number) => '2027-11-0' + day

replay('Lucía receipt labels and corrections', 9, async (t, check) => {
  const { send, memory, accept, page } = trial(t)
  page('finance', 'Money.')
  const main = 'my money is mostly in euros, some usd and gbp from brands abroad'
  await send(oct(25), 'fyi ' + main, [fact(main, '', '', 'preference', '', { about: 'map:finance', key: 'currency_mix' })])
  accept()
  const sale = '2 sessions at 60 for Jon, paid three days ago'
  const units = { action: 'new', quantity: '2', unit_price: '60' }
  await send(oct(29), sale, [fact(sale, '120', 'Jon', 'income', 'three days ago', units)])
  const jon = () => memory.facts().filter(f => f.person === 'Jon' && f.flow === 'income')
  const card = memory.suggestions()[0]
  check('3/34 verified total and main unit', card?.afterText.includes('120 EUR (your usual currency)') === true &&
    jon()[0]?.amount === '12000' && localDay(jon()[0]!.validFrom) === oct(26), card?.afterText)
  for (const [q, action, when] of [
    ["Jon paid three days ago so the 26th, and it's 2 x 60 = 120 total", 'repeat', 'three days ago'],
    ['the Jon one, same payment, only the date was wrong', 'correction', '']
  ] as const) {
    const reply = await send(oct(29), q, k => [fact(q, '120', 'Jon', 'income', when, { ...units, total: '120',
      currency: 'EUR', action, replaces: k.find(f => f.text.includes('Jon'))?.id })], { type: 'correction', operation: 'income' })
    check('38/39 ' + q, !reply.answer.includes('?') && jon().length === 1 && jon()[0]?.currency === 'EUR' &&
      localDay(jon()[0]!.validFrom) === oct(26) && memory.suggestions().length === 1, reply.answer)
  }
  accept()
  const talk = 'anteayer me pagaron 75 por una charla en el gimnasio'
  await send(oct(31), talk, [fact(talk, '75', '', 'income', 'anteayer')], { language: 'es' })
  accept()
  both(check, '125 Jon', await send(nov(8), 'when did jon pay for his two sessions, and how much was it', [],
    { operation: 'recall' }, marker('INCOME', '', 'party')), includes(oct(26), '€120'))
  both(check, '140 income list', await send(nov(8), 'how much did I make in october', [], { operation: 'income', scope: 'all' },
    marker('INCOME', '', 'all', { total: true })), s => includes(oct(26), '€120', '€75', 'Money plugin')(s) && !/me pagaron/i.test(s))
  const first = 'Kinetic paid 900 today, half the reels'
  const last = 'Hollis Media sent 300 for the podcast today'
  await send(oct(30), first, [fact(first, '900', 'Kinetic', 'income', 'today', { action: 'partial' })])
  await send(oct(30), last, [fact(last, '300', 'Hollis Media', 'income', 'today')])
  const correction = 'that was dollars, not euros'
  await send(oct(30), correction, k => [fact(correction, '900', 'Kinetic', 'income', '', { currency: 'USD',
    action: 'correction', replaces: k.find(f => f.person === 'Kinetic')!.id })], { type: 'correction', operation: 'income' })
  check('42 unnamed currency clarification refers to the last receipt', memory.facts().some(f => f.person === 'Kinetic' &&
    f.currency === 'EUR') && memory.facts().some(f => f.person === 'Hollis Media' && f.currency === 'USD'), memory.suggestions().map(s => s.afterText))
  accept()
  const back = 'Pablo Ruiz gave me back 40'
  await send(nov(3), back + ', I paid him too much', [fact(back, '40', 'Pablo Ruiz', 'refund', '', { about: 'map:finance/spending' }),
    fact('I paid him too much', '', 'Pablo Ruiz', 'detail', '', { action: 'keep', about: 'map:finance/spending' })])
  check('86 one reviewable refund', memory.facts().filter(f => f.person === 'Pablo Ruiz').length === 1 &&
    memory.suggestions()[0]?.about === 'map:finance/refunds', memory.suggestions())
  accept()
  const follow = 'and the first part? when was that and how much'
  await send(nov(8), 'when did Kinetic pay the second half of the reels?', [], { operation: 'recall' }, 'OK', 'exam')
  both(check, '122 follow-up with a verified pick', await send(nov(8), follow, [], { operation: 'recall' },
    k => marker('INCOME', '', 'party', { matches: k.filter(f => f.person === 'Kinetic').map(f => f.id) }), 'exam'), includes('900', 'Kinetic'))
  check('no overwritten approved payments', jon().length === 1 && jon()[0]?.amount === '12000')
})

replay('Lucía estimates, refunds and repeat labels', 7, async (t, check) => {
  const { send, memory, accept, page } = trial(t)
  page('finance/income', 'Income.')
  page('finance/spending', 'Spending.')
  const rent = 'gym rent paid 600 this morning'
  await send(oct(25), rent, [fact(rent, '600', '', 'expense', 'this morning', { action: 'new' })])
  accept()
  const again = 'gym rent paid 600 again, november'
  const reply = await send(nov(1), again, k => [fact(again, '600', '', 'expense', 'November 2027', { action: 'repeat',
    replaces: k.find(f => f.flow === 'expense')!.id })], { scope: 'topic', subject: 'gym rent' })
  check('64 November receipt not lost', memory.suggestions().length === 1 && !reply.answer.includes('Which payment'), reply.answer)
  const other = "this is november's rent, the october one was separate"
  const confirmed = await send(nov(1), "no, it's another one. " + other, [fact(other, '600', '', 'expense', nov(1), { action: 'new' })],
    { type: 'correction', operation: 'expense', confirmation: 'new' })
  check('67 lands once', !confirmed.answer.includes('?') && memory.suggestions().length === 1 &&
    memory.facts().some(f => f.amount === '60000' && localDay(f.validFrom) === nov(1)), confirmed.answer)
  accept()
  const estimate = 'membership estimate 520, not paid yet'
  const balance = { about: 'map:finance/spending', key: 'unpaid', action: 'keep' }
  await send(oct(31), estimate, [fact(estimate, '520', '', 'unpaid', '', balance)], { scope: 'topic', subject: 'membership' })
  const income = 'please put the membership under Income, not Spending'
  await send(oct(31), income, k => [fact(income, '520', '', 'unpaid', '', { ...balance, action: 'change',
    about: 'map:finance/income', replaces: k.find(f => f.kind === 'unpaid')!.id })], { type: 'correction', scope: 'topic', subject: 'membership' })
  check('55/61 correction moves the amount to Income', memory.suggestions().some(s => s.about.endsWith('/income') && s.afterText.includes('520')) &&
    memory.facts().filter(f => f.kind === 'unpaid').length === 1, memory.suggestions())
  accept()
  const payout = 'membership payout came in, 497'
  await send(nov(5), payout, [fact(payout, '497', '', 'income', '', { action: 'new' })], { scope: 'topic', subject: 'membership payout' })
  check('102 closes estimate', memory.suggestions()[0]?.action === 'change', memory.suggestions())
  accept()
  check('no open estimate', !memory.facts().some(f => f.kind === 'unpaid') && memory.facts().some(f => f.amount === '49700'))
  const deal = 'Sunday Club confirmed the reel, 900, they pay in a week'
  const agreement = await send(nov(4), deal, [fact('Sunday Club confirmed the reel', '', 'Sunday Club', 'sale', '', { total: '900' }),
    fact('they pay in a week', '900', 'Sunday Club', 'unpaid', 'in a week', { action: 'new', about: 'map:finance/income' })],
    { type: 'mixed', operation: 'remember', request: deal })
  check('96 one agreement without a sale', !agreement.answer.includes('?') && memory.suggestions()[0]?.afterText.includes('900') === true &&
    memory.facts().some(f => f.kind === 'unpaid' && f.amount === '90000'), agreement.answer)
  const restate = 'sunday club reel is 900, confirmed, not paid yet, due 11 november'
  const next = await send(nov(4), restate, [fact(restate, '900', '', 'unpaid', '11 november', { action: 'new', about: 'map:finance/income' })],
    { type: 'mixed', operation: 'remember' })
  check('100 actual statement', !next.answer.includes('?') && !memory.facts().some(f => f.flow && f.amount === '90000'), next.answer)
})

replay('Lucía prices across the new year', 6, async (t, check) => {
  const { page, send, accept, memory } = trial(t)
  const brands = 'map:business/brands/rates', coaching = 'map:business/coaching/prices'
  page('business/brands/rates', 'Brand rates. reel 900. story 450, max 3 per month.')
  const old = 'Coaching session: 60 EUR, 45 min.'
  page('business/coaching/prices', 'Coaching prices. ' + old + ' 10-pack 540, valid 3 months.')
  const reel = 'from 1 November a reel is 1,000'
  await send(oct(26), reel, [fact(reel, '1000', '', 'rate', '', { key: 'reel_rate', about: brands, valid_from: nov(1) })])
  accept()
  const price = (date: string, q: string, subject = '', language = 'en') => send(date, q, [], { operation: 'recall' },
    marker('PRICE', subject, subject ? 'topic' : 'all', { language }))
  both(check, '31 still 900', await price(oct(28), 'what do I charge for a reel this week?', 'reel'), s => s.includes('900') && !s.includes('1,000'))
  for (const [i, q] of ['from January a coaching session is 70, not 60', 'keep coaching at 60 for now, the 70 only starts in january'].entries()) {
    await send(oct(30), q, [fact(q, '70', '', 'rate', '', { key: 'coaching_session', action: 'change', about: coaching,
      oldLine: old, valid_from: '2028-01-01', currency: 'EUR', text: old.replace('60', '70') })])
    const card = memory.suggestions()[0]!
    check('44/49 ' + q, includes('60', '70', 'January 2028')(card?.afterText ?? ''), card?.afterText)
    memory.decide(card.id, i ? 'accept' : 'reject')
  }
  const minimum = 'brand minimum is 800 now'
  await send(nov(1), minimum, [fact(minimum, '800', '', 'rate', '', { about: brands, key: 'brand_minimum', text: 'My minimum brand deal rate is 800.' })])
  accept()
  both(check, '144 bare marker', await send(nov(8), "what's my brand minimum now", [], { operation: 'recall' }, '[PRICE]'), includes('800'))
  both(check, '148 current menu', await price(nov(8), 'what are all my prices?'), s =>
    includes('1,000', '450', '540', '3 months', '60', '70')(s) && !s.includes('900'))
  both(check, '143 January across year boundary', await price(nov(8), '¿Cuánto cobro por una sesión de coaching a partir de enero?',
    'sesión de coaching', 'es'), s => includes('70', 'sesión')(s) && !s.includes('Coaching session'))
})

// The shorter live replay also returned quantity as a phrase and
// attached a confirmation to the debt rather than to the payment.
replay('Lucía live variations on payment evidence', 7, async (t, check) => {
  const { page, send, accept, memory } = trial(t)
  page('profile', 'Main currency: EUR')
  const jon = '2 sessions at 60 for Jon, paid three days ago'
  const carla = 'Carla Vidal bought 5 sessions at 60 with 10% off, 270 total, paid last Friday'
  for (const [q, name, kind, when, quantity, total, day, amount] of [
    [jon, 'Jon', 'income', 'three days ago', '2 sessions', '', oct(26), '12000'],
    [carla, 'Carla Vidal', 'sale', 'last Friday', '', '270', oct(29), '27000']
  ] as const) {
    await send(q === jon ? oct(29) : nov(1), q, [fact(q, '', name, kind, when, {
      action: q === jon ? 'keep' : 'new', quantity, unit_price: '60', total, about: 'map:finance/income' })])
    const paid = memory.facts().find(f => f.person === name)
    check(name, paid?.amount === amount && localDay(paid.validFrom) === day && memory.suggestions().length === 1, paid)
    accept()
  }
  const expense = 'le pagué a Pablo Ruiz 350 por el rodaje'
  await send(oct(28), 'ayer ' + expense, [fact(expense, '350', 'Pablo Ruiz', 'expense', 'yesterday', { action: 'new' })],
    { language: 'es' })
  check('30 omitted day prefix', memory.suggestions()[0]?.afterText.startsWith(oct(27)) === true)
  accept()
  const debt = 'Kinetic owes me 1,800 for the reel series, not paid yet'
  await send(oct(26), debt, [fact(debt, '1800', 'Kinetic', 'unpaid', '', { about: 'map:finance/income' })])
  accept()
  const part = 'Kinetic paid 900 today, half the reels'
  await send(oct(30), part, [fact(part, '900', 'Kinetic', 'income', 'today', { action: 'partial' })])
  accept()
  const receipt = (q: string, action: string) => (k: Known[]) => [fact(q, '900', 'Kinetic', 'income', nov(2), {
    action, replaces: k.find(f => f.kind === 'unpaid')!.id })]
  const last = 'Kinetic paid the other 900, so the reels are all paid'
  await send(nov(2), last, receipt(last, 'sale-then-payment'))
  const more = 'Kinetic paid 900 more'
  await send(nov(2), 'a new payment, the other half. ' + more, receipt(more, 'new'), { confirmation: 'new' })
  check('79 exactly two halves', memory.suggestions().length === 1 &&
    memory.facts().filter(f => f.flow && f.person === 'Kinetic').length === 2, memory.suggestions())
  accept()
  const rejected = trial(t)
  await rejected.send(oct(30), part, [fact(part, '900', 'Kinetic')])
  rejected.memory.decide(rejected.memory.suggestions()[0]!.id, 'reject')
  check('rejection explains removal and recovery', !rejected.memory.facts().length &&
    includes('removed', 'amount', 'currency', 'date')(rejected.memory.visibleTurns('work').at(-1)?.notice ?? ''))
  for (const [promise, name, price, payment, amount] of [
    ['Sunday Club confirmed the reel, 900, they pay in a week', 'Sunday Club', '900', 'Sunday Club paid the reel 900 today', '900'],
    ['I have an unpaid membership estimate of 520.', '', '520', 'membership payout came in, 497', '497']
  ] as const) {
    await send(nov(4), promise, [fact(promise, price, name, 'unpaid', '', { about: 'map:finance/income', key: promise })])
    accept()
    await send(nov(5), payment, k => [fact(payment, amount, name, 'income', '', { action: 'correction',
      replaces: k.find(f => f.kind === 'unpaid' && f.text.includes(price))!.id })],
      { type: 'correction', scope: 'topic', subject: name || 'membership', matches: ['1'] })
    check('settled ' + promise, memory.suggestions()[0]?.action === 'change' &&
      memory.facts().some(f => f.kind === 'payment' && f.amount === amount + '00' && f.currency === 'EUR' && f.text.includes(payment.split(' ')[0]!)), memory.suggestions())
    accept()
  }
})

replay('r4- income with a count and a unit price', 9, async (t, check) => {
  const deposit = 'Nike paid 200 deposit today for 5 reels at 100'
  const first = 'Jon paid 60 today, first of his 2 sessions at 60'
  for (const [q, person, amount, quantity, unit_price, action, expected, kind = 'income'] of [
    [deposit, 'Nike', '200', '5', '100', 'partial', '20000'],
    [deposit, 'Nike', '200', '5', '100', 'partial', '20000', 'sale'],
    [deposit, 'Nike', '200', '5', '100', 'new', '20000'],
    ['Nike paid 250 today, half of the 5 reels at 100', 'Nike', '250', '5', '100', 'partial', '25000'],
    [first, 'Jon', '60', '2', '60', 'partial', '6000'],
    [first, 'Jon', '60', '2', '60', 'new', '6000'],
    ['Gumroad paid me 88 today for 2 presets at 50', 'Gumroad', '88', '2', '50', 'new', '8800'],
    ['2 sessions at 60 for Jon, paid today', 'Jon', '60', '2', '60', 'new', '12000']
  ] as const) {
    const { memory, page, send, accept } = trial(t)
    page('profile', 'Main currency: EUR')
    const { answer } = await send(20, q, [fact(q, amount, person, kind, 'today', { quantity, unit_price, action,
      about: 'map:finance/income' })])
    const cards = memory.suggestions()
    accept()
    const [paid, extra] = memory.facts()
    check(kind + ' ' + action + ' ' + q, !answer.includes('?') && cards.length === 1 && cards[0]?.status === 'pending' &&
      !extra && paid?.kind === 'payment' && paid.flow === 'income' && paid.person === person && paid.amount === expected &&
      paid.currency === 'EUR' && localDay(paid.validFrom) === '2027-05-20', [answer, paid?.text])
    if (q === deposit && action === 'partial' && kind === 'income') {
      const again = '200 in total', named = 'Nike paid 200 in total today'
      const receipt = { action: 'new', total: '200' }
      const total = await send(20, again, [fact(again, amount, '', 'income', '', receipt)])
      const repeat = await send(20, named, [fact(named, amount, person, 'income', 'today', receipt)])
      check('repeat deposit retains payer', total.answer.includes('counted once') && repeat.answer.includes('same') &&
        memory.facts().length === 1 && memory.facts()[0]?.person === person &&
        !memory.suggestions().some(s => s.status === 'pending'), [total.answer, repeat.answer])
    }
  }
})

replay('r4- payment corrections before and after approval', 8, async (t, check) => {
  for (const approved of [false, true]) for (const [q, person, kind, action] of [
    ['It was Adidas, not Nike', 'Adidas', 'income', 'correction'],
    ['Wait, Nike has not paid yet', 'Nike', 'income', 'remove'],
    ['No, I paid Nike, it was an expense', '', 'expense', 'correction'],
    ['The Nike one, same payment', 'Nike', 'income', 'correction']
  ] as const) {
    const { memory, home, page, send, accept } = trial(t)
    page('profile', 'Main currency: EUR')
    const paid = 'Nike paid me 500 today'
    await send(20, paid, [fact(paid, '500', 'Nike', 'income', 'today', { action: 'new' })])
    if (approved) accept()
    const { answer } = await send(20, q, known => [fact(q, '500', person, kind, '', {
      action, replaces: known.find(f => f.person === 'Nike')!.id
    })], { type: 'correction' })
    const cards = memory.suggestions()
    accept()
    const payments = memory.facts().filter(f => f.kind === 'payment')
    const line = readPage(home, 'map:finance/income')?.text ?? ''
    const one = payments.length === 1 && payments[0]?.amount === '50000' && payments[0].currency === 'EUR'
    const ok = action === 'remove' ? !payments.length && !line.includes('500') && (!approved || cards[0]?.action === 'remove') :
      person === 'Adidas' ? one && payments[0]?.person === person && line.includes(person) && !line.includes('Nike') :
      kind === 'expense' ? one && answer.includes('Which payment') :
      one && answer.includes('counted once') && cards.length === Number(!approved)
    check((approved ? 'approved ' : 'waiting ') + q, ok, [answer, line])
  }
})
