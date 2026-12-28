import type { Provider } from '@alrai/ai'
import type { ProposedAmount } from './tools.ts'
import { localDay, mapPath } from '@alrai/kit'
import { addedDay, continuesReceipt, currencies, currencyReply, dayReply, display, ground, hasSchedule, itemWords, markUsualCurrency, measureText, minor, needsDirection, numbers, period, quoted, quotedCurrency, statedAmount, type Context, type Notes, type Observation, type Query } from '@alrai/memory'

const string = { type: 'string' }
const choice = (...values: string[]) => ({ ...string, enum: values })
const object = (properties: Record<string, object>) => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties
})
const kinds = choice('detail', 'person', 'rate', 'income', 'expense', 'refund', 'return', 'unpaid', 'ending', 'percent', 'currency', 'event', 'preference', 'decision', 'pattern', 'sale', 'tentative')
const operations = choice('remember', 'recall', 'rate', 'income', 'expense', 'percent', 'status')
const intents = ['new', 'same', 'correction', 'detail', 'sale-then-payment', 'partial'] as const
const actions = choice('add', 'change', 'remove', 'repeat', 'none', 'keep', ...intents)
const fact = object({
  quote: string, text: string, kind: kinds, amount: string, currency: string, quantity: string, unit_price: string, total: string, price: string, valid_from: string,
  valid_until: string, when: string, person: string, role: string, about: string,
  key: string, action: actions, replaces: string, oldLine: string
})
const messageTypes = choice('question', 'request', 'statement', 'correction', 'mixed', 'social', 'secret')
const schema = object({
  type: messageTypes, language: string,
  request: string, operation: operations, subject: string, scope: choice('all', 'party', 'topic'), period: string,
  matches: { type: 'array', items: string },
  facts: { type: 'array', items: fact }
})

const instruction = `Classify the latest member message only. Set language to its two-letter code. No tools. Never save secrets (passwords, keys or card numbers).
type: question, request (work for the assistant), statement (facts about the member or others), correction, mixed (facts plus a task), or secret. Copy the exact question or task into request. Extract independent factual clauses even inside requests, including reminders to self and requests to remember several rules. Copy only the task into request. Never store the task, questions, hypothetical examples or assistant text.
operation: remember facts, recall normal answers, status ONLY for Map approval, rate for a dated price. For how much was received or spent (even net, gross or total) choose income or expense. scope: all, party for a named person/company, topic for a category. subject: exact name or topic from request, or known ID for approval. For a topic put matching payment and refund IDs in matches. Never add amounts. Copy the requested time range into period. Leave it empty for all time. Use percent for the amount of a share.
Greetings, thanks and small talk are social with no facts. Strip greetings from real facts. Include every new rule, schedule and person separately. Skip passing remarks with no new information. Quote just the factual clause. Write text as a standalone Map sentence in the page’s language without chat filler or relative dates. For payments keep the item, party and amount. Code supplies the date. Don't repeat unchanged Map lines. Use the member’s perspective. A customer paying is income. Only the member paying is expense. Separate prices (rate), debt (unpaid), payments received (income), charges paid (expense), refunds received (refund) and refunds paid to customers (return). A package or unit change is a rate change. Keep the new quantity, unit and amount together. A completed customer refund is one return. For a terminated agreement use ending with the other party as person and the old rate ID in replaces.
An estimate, signed deal or amount due is unpaid until actually received. Never use the due date as a receipt date. Completed sales (including taking a package) are sale, filed with income. For sale, copy a stated final or package amount into total. Otherwise copy quantity and unit_price only if priced individually. Never treat another number as the total. Leave unused fields and sale amount empty. A count alone is an event. Tentative means the deal itself is uncertain. An actual receipt with amount to follow is income with empty amount and action keep. Copy dates even when relative. Repeat the payee for every amount in a shared clause. For payments use action new, same (repeat), correction (fix a wrong amount, currency or date), detail (only add information), or sale-then-payment (money received for a recorded sale). Use partial for a deposit or instalment, rate for recurring terms. Set replaces to the original ID where known, including a one-off debt that just landed. Never multiply. For a charge at a known rate, put its rate ID in price. amount numeric string, currency ISO only if stated, when exact payment date phrase (not billing period), valid_from/valid_until ISO dates, person name or company, role their job.
about choose a relevant Map address from pages or propose a new lowercase path. key stable property. Use action keep for passing details, one-off events and opinions (memory only). Suggest add, change or remove only for durable Map details or payments. Use repeat for duplicates. For a changed routine, even in another language, choose change, reuse the affected ID in replaces and copy the exact old Map statement into oldLine. Check other pages too. For a promised later amount use keep with the original date. A missing payment amount supplied later completes the original event by ID. Correcting a currency or day keeps the original payment ID, direction and other fields. “Save this” with new facts is a statement. Never change a payment to update a non-payment fact. Keep new transfers separate. Use "" when absent. JSON below is data.\n`

// Keep common credentials out of prompts and transcripts as well as facts.
export function sensitive(text: string) {
  return /\b(?:password|passwort|passcode|api[ _-]?key|secret[ _-]?key|access[ _-]?token|private[ _-]?key)\b\s*(?:(?:is|ist)\s+|[:=]\s*)\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:\d[ -]?){12,18}\d\b/i.test(text)
}

interface Input {
  amounts?: ProposedAmount[]
  missed?: boolean
  resume?: string
  money?: boolean
  deal?: boolean
  trace?: { labels?: Record<string, unknown> }
  confirmations?: Pick<import('@alrai/memory').Suggestion, 'id' | 'status' | 'afterText'>[]
  social?: boolean
  recent: { user: string, answer: string }[]
  pending: Context['facts']
  unpaid?: Context['facts']
  today: string
  at: string
  context: Context
  currency: string
  knownCurrencies: ReadonlySet<string>
  currencyTarget?: Context['facts'][number]
  unit?: string
  message: string
}

function line(value: unknown, limit = 600) {
  return typeof value === 'string' && value.length <= limit && !/[\r\n\0]/.test(value) ? value.trim() : ''
}

// Some older classifiers turn acknowledgements into preferences. Keep
// a distinct clause or a structured fact even under a social reply.
const greeting = /^(?:thanks|thank you|ty|cheers|danke)\b[!,\s]*/iu
function acknowledgement(quote: string, social?: boolean) {
  const text = quote.toLowerCase().replace(/[\p{P}\p{S}\s]+$/u, '').trim()
  const rest = text.replace(greeting, '')
  if (social && /^\p{L}{1,3}!+$/u.test(quote)) return true
  if (rest === text) return /^(?:haha )?love it$/.test(text)
  if (social && !/[,;.!?\d]/.test(text) && rest.split(/\s+/).length <= 2) return true
  if (social && /^(?:you['’]re|you are|du bist)\b/.test(rest)) return true
  return !rest || /^for \w+ing [\p{L} ]*(?:this|that|it)$/u.test(rest) ||
    /^(?:that (?:helps|worked)|(?:that was|you['’]re|you are|du bist) (?:the )?(?:best|great|perfect|super|helpful))$/.test(rest)
}

// Join two quotes only when there is one transfer and at most one
// related order. A second party, price or payment needs its own evidence.
function completeTransfer(payment: Record<string, unknown>, facts: Record<string, unknown>[], input: Input, correction: boolean) {
  const { message, at, pending } = input
  const quote = line(payment.quote)
  if (message.length > 360 || /[\r\n?？]/.test(message) || !quoted(message, quote) ||
      payment.quantity || payment.action === 'remove' || facts.length > 2) return
  const order = facts.find(f => f !== payment)
  const party = line(payment.person) || line(order?.person)
  if (order && (order.kind !== 'event' || !quoted(message, line(order.quote)) ||
      order.person && !quoted(line(order.person), party))) return
  const when = line(payment.when)
  const amount = statedAmount(message, line(payment.amount))
  if (!amount) return
  if (order || !line(payment.text) || !payment.amount || !/\d/.test(quote)) {
    const date = period(when && quoted(message, when) ? when : quote, at, true)
    if (date?.from && date.from === date.until) {
      payment.amount = amount
      payment.person = party
      payment.text = payment.quote = message
    }
  }
  // An answer to the last turn can omit the receipt ID. Never guess
  // between open payments for the same client.
  const prior = pending.length === 1 && pending[0]
  if (!prior || prior.flow !== payment.kind || payment.replaces || when ||
      party && prior.person && !quoted(prior.person, party) && !quoted(party, prior.person)) return
  if (prior.kind === 'event') {
    if (!correction && message.trim() !== amount) return
    if (input.context.facts.some(f => f.id !== prior.id && f.kind === 'event' &&
      f.flow === prior.flow && f.person === prior.person)) return
  } else if (!correction || !quoted(message, party)) return
  payment.replaces = prior.id
  payment.action = 'change'
}

function repeatedPayment(prior: Context['facts'][number], message: string): Observation {
  return { ...prior, validFrom: localDay(prior.validFrom), validUntil: '', quote: message, action: 'none',
    intent: 'repeat', replaces: prior.id, oldLine: '', reason: '', confidence: 1 }
}

// Keep provider transport out of the store. A later tool can pass the same
// structured result through this validator without making another model call.
export function parseNotes(data: Partial<Query> & {
  type?: string, facts: Record<string, unknown>[], summary?: string, usedFacts?: string[], usedPages?: string[]
}, input: Input): Notes {
  if (sensitive(input.message) || data?.type === 'secret') return { facts: [], summary: '', secret: true }
  if (!Array.isArray(data?.facts)) throw new Error('Invalid memory response.')
  if (input.social && data.type === 'social') return { facts: [], summary: '' }
  const disputed = input.social || data.type === 'social'
  data.facts = data.facts.filter(f => {
    const quote = line(f?.quote)
    if (f?.kind === 'tentative' || f?.amount || f?.person || f?.replaces) return true
    // A passing comment is not evidence that an event happened today.
    if (f?.kind === 'event' && !f.quantity && !f.when && !/\d/.test(quote) && addedDay(line(f.text), quote)) return false
    if (acknowledgement(quote, input.social)) return false
    const tail = quote.replace(greeting, '')
    if (tail !== quote && tail) {
      if (line(f.text) === quote) f.text = tail
      f.quote = tail
    }
    return true
  })
  if (data.type === 'social' && data.facts.length) data.type = 'statement'
  const resolve = (ref: string) => input.context.facts[Number(ref) - 1]?.id ?? ref
  // A classifier may label the entire message as a request even when
  // it also picked several factual clauses. Never save the task itself.
  if (data.type === 'request') {
    data.facts = data.facts.filter(f => {
      const quote = line(f.quote)
      return quote && quoted(input.message, quote) && !quoted(quote, input.message) &&
        (!data.request || quoted(data.request, input.message) || !quoted(data.request, quote))
    })
    if (data.facts.length) data.type = 'mixed'
  }
  // Use the amount roles, even when a completed sale was labelled income.
  // ground still requires the count, unit price and arithmetic in the quote.
  for (const f of data.facts) {
    if ((f.kind === 'income' || f.kind === 'sale') && f.unit_price && !/^\d+$/.test(line(f.quantity))) {
      // The count can arrive as a phrase ("2 sessions") or be omitted.
      // Only recover it from an explicit count-at-price construction.
      const count = line(f.quote).match(/(?:^|\s)(\d{1,9})\s+[\p{L} -]+?\s+at\s+[€£$]?(\d+(?:[.,]\d+)*)/iu)
      if (count && minor(count[2]!) === minor(line(f.unit_price)) &&
          (!f.quantity || quoted(line(f.quote), line(f.quantity)) || line(f.quantity).startsWith(count[1]! + ' '))) f.quantity = count[1]
    }
    // A part payment cannot be calculated from the whole order.
    if (f.kind === 'sale' && f.action === 'partial') {
      f.kind = 'income'
      f.amount ||= f.total
    }
    if (f.kind !== 'income' || !f.quantity || !f.unit_price || f.replaces ||
        f.action === 'partial' || f.action === 'correction') continue
    // The payout may differ from the order price. When it equals the
    // unit price, the member must have written that figure twice.
    const paid = minor(line(f.amount))
    const mentions = paid && numbers(line(f.quote)).filter(n => !n.unit && n.amount === paid).length
    if (!mentions || mentions === 1 && paid === minor(line(f.unit_price))) f.kind = 'sale'
  }
  const transfers = data.facts.filter(f => ['income', 'expense', 'refund', 'return', 'sale'].includes(line(f?.kind)))
  // A separately labelled settlement can supply this sale's final amount.
  const order = transfers.find(f => f.kind === 'sale')
  const paid = transfers.find(f => f.kind === 'income')
  // One agreement can be tagged as a sale and as a receipt still
  // awaited. A due day is not evidence that the amount has arrived.
  const due = data.facts.find(f => f.kind === 'unpaid')
  if (order && due && data.facts.length === 2 && order.person && order.person === due.person &&
      order.total && order.total === due.amount && quoted(input.message, line(due.quote)) &&
      quoted(input.message, line(order.quote)) && statedAmount(input.message, line(order.total)) &&
      !/[?？\r\n]/.test(input.message) && input.message.length <= 360) {
    due.quote = due.text = input.message
    data.facts = [due]
    transfers.length = 0
    data.request = ''
    data.type = 'statement'
  }
  if (order && paid && transfers.length === 2 && paid.action === 'keep' && !paid.amount && paid.when &&
      order.quote === paid.quote && order.person && order.person === paid.person) {
    order.kind = 'unpaid'
    order.amount = order.total
    order.text = order.quote
    order.action = 'add'
    data.facts = data.facts.filter(f => f !== paid)
    transfers.length = 0
  }
  if (order && paid && transfers.length === 2 && (!paid.person || order.person === paid.person) &&
      (!order.currency || !paid.currency || order.currency === paid.currency) &&
      quoted(input.message, line(paid.quote)) && statedAmount(line(paid.quote), line(paid.amount)) &&
      (paid.action === 'sale-then-payment' || order.when === paid.when && order.person &&
        !itemWords(line(paid.quote), [paid.person, paid.currency, paid.when].join(' ')).length)) {
    paid.person ||= order.person
    transfers.splice(transfers.indexOf(order), 1)
    data.facts = data.facts.filter(f => f !== order)
  }
  // A quoted Map preference is evidence for this payment only. Never
  // copy it into chat memory where it could survive editing the page.
  let currency = input.currency
  if (transfers.length) {
    const mapUnits = new Set<string>()
    data.facts = data.facts.filter(f => {
      const source = line(f.quote)
      if (f.kind !== 'currency' || f.action !== 'keep' || quoted(input.message, source)) return true
      const code = line(f.currency)
      if (quotedCurrency(input.context.pages, f.about, source, code)) mapUnits.add(code)
      return false
    })
    if (!currency && mapUnits.size === 1) currency = [...mapUnits][0]!
  }
  const record = data.type ? ['mixed', 'statement', 'correction'].includes(data.type) :
    data.facts.length > 0 && (!data.operation || data.operation === 'remember' || data.operation === 'status')
  const operation = record && data.type !== 'mixed' ? 'remember' :
    line(data.operation) === 'gross' ? 'income' : data.operation ?? 'recall'
  if (!operations.enum.includes(operation)) throw new Error('Invalid memory operation.')
  // A handover can be split into a departure and a successor, with
  // the latter also copied into request. Both are statements about people.
  const handover = data.operation === 'remember' && data.facts.some(f => f.kind === 'person' && f.action === 'change' && f.replaces) &&
    data.facts.some(f => f.kind === 'person' && f.action === 'add' && f.person && f.quote === data.request)
  const request = handover ? '' : line(data.request, 4000)
  const question = data.type === 'mixed' && request && input.message.includes(request) ? request : input.message
  const subject = line(data.subject)
  const query: Query = { operation, request: question, period: line(data.period), scope: data.scope, language: line(data.language),
    matches: Array.isArray(data.matches) ? data.matches.map(resolve).filter(id => input.context.facts.some(f => f.id === id)) : [],
    subject: operation === 'status' ? resolve(subject) : subject }
  const notes: Notes = {
    query, facts: [], summary: data.type ? '' : line(data.summary),
    usedFacts: Array.isArray(data.usedFacts) ? data.usedFacts.map((ref: string) => resolve(ref)) : [],
    usedPages: Array.isArray(data.usedPages) ? data.usedPages : []
  }
  const previous = input.currencyTarget
  if (previous && previous.amount && !previous.currency) {
    const code = input.unit
    if (code) {
      notes.facts.push({ ...previous, currency: code, validFrom: localDay(previous.validFrom), validUntil: '',
        text: measureText(previous, code), quote: input.message, action: 'change', replaces: previous.id,
        oldLine: previous.text, confidence: 1, reason: 'You confirmed the currency.' })
      return notes
    }
  }
  if (!record) {
    if (data.type || /[?？]/.test(input.message)) notes.summary = ''
    // Preserve independent context when the model picked the task but
    // missed all the facts. Don't make any unverified Map suggestions.
    if (data.type === 'request' && request && input.message.includes(request)) {
      const rest = input.message.replace(request, '').trim()
      if (/\p{L}/u.test(rest) && !/[?？]/.test(rest)) notes.summary = rest.slice(0, 360)
    }
    return notes
  }
  // Keep the task out of fallback wording even when the quote is too short.
  const message = data.type === 'mixed' && request && input.message.includes(request) ? input.message.replace(request, '').trim() : input.message
  const picked = transfers.length === 1 ? transfers[0] : undefined
  const correction = (intents.find(i => i === picked?.action) ?? data.type) === 'correction'
  const chosen = picked && resolve(line(picked.replaces))
  const when = line(picked?.when)
  const dayPhrase = when && quoted(message, when) && dayReply(when, input.at)
  const ready = input.pending.length === 1 && input.pending[0]
  const payer = line(picked?.person)
  const flow = picked?.kind === 'sale' ? 'income' : picked?.kind
  // A currency-only follow-up cannot change a different receipt merely
  // because the classifier copied its amount and ID from context.
  if (ready && ready.kind === 'payment' && picked && correction && picked.currency && picked.action !== 'remove' && flow === ready.flow &&
      data.facts.length === 1 && !/\d/.test(message) && !dayPhrase &&
      /^that (?:was|is)\b/i.test(message) && !quoted(message, payer) &&
      !input.context.facts.some(f => f.person && quoted(message, f.person)) &&
      message.split(/[\s,;.!]+/).some(w => w && currencyReply(w, input.knownCurrencies) === line(picked.currency).toUpperCase())) {
    picked.replaces = ready.id
    picked.amount = picked.person = picked.when = ''
    picked.kind = ready.flow
  }
  // An echoed amount alone does not confirm a repeat. Without a repeat
  // label, require an explicit confirmation before bypassing a correction.
  if (ready && ready.kind === 'payment' && ready.person && ready.amount && picked && correction &&
      chosen === ready.id && picked.action !== 'remove' && flow === ready.flow &&
      (!payer || quoted(ready.person, payer)) && quoted(message, ready.person) &&
      ready.amount === minor(line(picked.amount)) && (picked.action === 'repeat' || quoted(message, 'same payment')) &&
      data.facts.length === 1 && (!picked.currency || picked.currency === ready.currency) &&
      !/\d/.test(message) && !currencies(message).length && !period(message, input.at, true) &&
      input.recent.at(-1)?.user && statedAmount(input.recent.at(-1)!.user, line(picked.amount))) {
    notes.facts.push(repeatedPayment(ready, message))
    return notes
  }
  // The answer supplies direction only. Never copy a different amount,
  // person or date over the original event, or classify a lookup as an answer.
  const event = chosen ? input.context.facts.find(f => f.id === chosen) : ready
  if (event && needsDirection(event) && picked && (picked.kind === 'income' || picked.kind === 'expense') &&
      data.facts.length === 1 && !/[?？]/.test(message) && (!when || !quoted(message, when)) &&
      (!/\d/.test(message) || chosen && correction) &&
      (!picked.person || quoted(event.person, line(picked.person))) &&
      (!picked.amount || minor(line(picked.amount)) === event.amount) && quoted(message, line(picked.quote))) {
    const text = (picked.kind === 'income' ? 'Received from ' : 'Paid to ') + event.person + ' — ' +
      display(event.amount, event.currency ?? '')
    const about = input.context.pages.find(page => page.address === picked.about)?.address ?? event.about
    notes.facts.push({ ...event, about, kind: 'payment', flow: picked.kind, text, quote: message, action: 'change',
      validFrom: localDay(event.validFrom), validUntil: '', replaces: event.id, oldLine: '',
      confidence: 1, reason: 'You confirmed who paid.' })
    return notes
  }
  // Date-only corrections refer to a single compatible open payment.
  // Never reverse a refund just because the classifier swapped flows.
  if (ready && ready.amount && ready.kind === 'payment' && correction && picked && dayPhrase &&
      (!chosen || chosen === ready.id) && (!picked.person || !ready.person || quoted(ready.person, line(picked.person))) &&
      (!picked.amount || minor(line(picked.amount)) === ready.amount.replace(/^-/, '')) &&
      !statedAmount(message, line(picked.amount)) && data.facts.length === 1) {
    if (localDay(ready.validFrom) !== dayPhrase) {
      notes.facts.push({ ...ready, validFrom: dayPhrase, validUntil: '', quote: message, action: 'change',
        replaces: ready.id, oldLine: ready.text, reason: 'You corrected the payment date.', confidence: 1 })
    }
    return notes
  }
  // A retry can just restate the net amount or the day of a sale.
  // The earlier, complete receipt supplies the date, never a new day.
  if (ready && ready.kind === 'payment' && ready.flow === 'income' && ready.person &&
      picked?.kind === 'income' && picked.action === 'new' && data.facts.length === 1 &&
      !payer && !chosen && !when && !picked.currency && !currencies(message).length &&
      ready.amount === minor(line(picked.total)) && ready.amount === minor(line(picked.amount)) &&
      quoted(message, 'total') && !itemWords(message).length && numbers(message).length === 1 &&
      statedAmount(message, line(picked.amount))) {
    notes.facts.push(repeatedPayment(ready, message))
    return notes
  }
  if (ready && ready.kind === 'payment' && picked?.kind === 'sale' && data.facts.length === 1 &&
      ready.amount === minor(line(picked.total)) && (!picked.currency || ready.currency === picked.currency) &&
      (!picked.person || quoted(ready.person || '', line(picked.person)))) {
    if (dayPhrase === localDay(ready.validFrom) && dayReply(message, input.at) === dayPhrase) return notes
    const retry = picked.action === 'sale-then-payment' && !chosen && !picked.person && !picked.unit_price &&
      picked.quantity === '1' && ready.flow === 'income' && ready.person && localDay(ready.validFrom) === input.today &&
      !period(message, input.at, true) && itemWords(message).length <= 2
    if ((picked.action === 'repeat' || retry) &&
        !when && statedAmount(message, line(picked.total)) &&
        itemWords(ready.text).some(word => itemWords(message).includes(word))) {
      notes.facts.push(repeatedPayment(ready, message))
      return notes
    }
  }
  const leading = message.split(/[.;](?:\s|$)/)[0]!
  const calendar = input.pending.some(f => f.kind === 'undated') || correction || chosen ?
    period(leading, input.at, true) : undefined
  // Without an ID require one compatible receipt, even across turns.
  if (!chosen && correction && picked?.amount && data.facts.length === 1) {
    const confirmedDay = dayReply(leading, input.at)
    const party = line(picked.person)
    const named = (name: string) => name.split(/\s+/).some(word => word.length >= 4 && quoted(message, word))
    const matches = input.context.facts.filter(f => (f.kind === 'payment' || f.kind === 'undated') &&
      f.flow === picked.kind && f.amount === minor(line(picked.amount)) && f.person && (!party || quoted(f.person, party)) &&
      (named(party || f.person) && !when || party && confirmedDay && (f.kind === 'undated' || localDay(f.validFrom) === confirmedDay)))
    if (matches.length === 1 && matches[0]) {
      const match = matches[0]
      const same = match.kind === 'payment' && (!picked.currency || match.currency === picked.currency)
      if (same && (confirmedDay || !party)) return notes
      picked.replaces = match.id
      picked.action = same ? 'same' : 'correction'
    }
  }
  // An amount echoed from context is not evidence for a new sale.
  if (data.type === 'correction' && picked?.action === 'new' && picked.person && picked.amount && dayPhrase &&
      data.facts.length === 1 && !statedAmount(message, line(picked.amount)) &&
      input.context.facts.some(f => f.kind === 'payment' && f.flow === picked.kind && f.amount === minor(line(picked.amount)) &&
        f.person === picked.person && localDay(f.validFrom) === dayPhrase)) return notes
  const ref = picked && resolve(line(picked.replaces))
  const selected = ref && input.context.facts.find(f => f.id === ref && f.kind === 'undated')
  const undated = selected ? [selected] : input.pending.filter(f => f.kind === 'undated')
  const explained = undated.length && data.facts.length <= 1 && (correction || !transfers.length &&
    data.facts.every(f => f.kind === 'event' && !f.person && !f.amount)) &&
    calendar?.from && calendar.from === calendar.until && calendar.from <= input.today && /\d/.test(leading) &&
    (!picked || !picked.person || quoted(undated[0]?.person ?? '', line(picked.person))) &&
    (!picked?.amount || undated[0]?.amount?.replace(/^-/, '') === minor(line(picked.amount)))
    ? calendar.from : undefined

  // A reply can repeat the last card's amount in the labels alone.
  // Never save an extra amount-less event for that confirmation.
  if (ready && ready.kind === 'payment' && picked?.action === 'new' && data.type === 'correction' &&
      data.facts.length === 1 && !/\d/.test(message) && !picked.person && !ready.person &&
      ready.flow === picked.kind && ready.amount === minor(line(picked.amount)) &&
      itemWords(ready.text).some(w => itemWords(message).includes(w))) return notes

  // A date answer can be followed by an explanation. Only interpret
  // the leading date when this chat is actually waiting for one.
  const prefix = undated.length && data.facts.length <= 1 && (data.type === 'correction' ||
    !data.facts.length || transfers[0]?.action === 'change') && !/[,;]\s*.*\d/.test(message)
    ? message.split(/[,;]/)[0]! : message
  const day = data.type !== 'mixed' && (dayReply(prefix, input.at) || explained)
  if (day && (undated.length || !transfers.length)) {
    if (undated.length === 1) {
      const previous = undated[0]!
      notes.facts.push({ ...previous, kind: 'payment', validFrom: day, validUntil: '', quote: message,
        text: day + ' — ' + previous.text, action: 'change', replaces: previous.id,
        oldLine: '', confidence: 1, reason: 'You confirmed the payment date.' })
      notes.summary = message
    } else if (undated.length > 1) notes.paymentIssue = 'target'
    return notes
  }
  const singlePayment = transfers.length === 1
  // Several recipients can share one quotation and date. Remove every
  // named party from the date evidence, not just this row's person.
  const shared = transfers.length > 1 && transfers.every(f => f.quote === transfers[0]?.quote && f.person)
    ? [...new Set(transfers.map(f => line(f.person)))] : []
  // A second amount can share the payer of a preceding clause.
  const first = transfers[0]
  if (first?.person && transfers.length > 1 && quoted(line(first.quote), line(first.person)) &&
      transfers.every(f => f.kind === first.kind && (!f.person || f.person === first.person))) {
    for (const f of transfers.slice(1)) {
      if (!f.person && continuesReceipt(message, line(first.quote), line(f.quote), input.at)) f.person = first.person
    }
  }
  const oneParty = transfers.length > 1 && transfers.every(f => f.person === transfers[0]!.person)
  if (singlePayment && first?.kind !== 'sale' && data.type !== 'mixed') completeTransfer(transfers[0]!, data.facts, input, correction)
  const breakdown = correction && transfers.length > 1 &&
    transfers.every(f => !f.replaces && f.amount && quoted(message, line(f.quote)))
  for (const f of data.facts.slice(0, 12)) {
    if (!f || !actions.enum.includes(line(f.action))) continue
    const kind = line(f.kind)
    if (!kinds.enum.includes(kind)) continue
    const key = line(f.key) || line(f.person) || kind
    const text = line(f.text)
    const raw = line(f.quote)
    const quote = data.type === 'mixed' && request && raw.includes(request) && raw !== request
      ? raw.replace(request, '').trim() : raw
    if (!text || !quote || sensitive(text) || /[?？]/.test(quote)) continue
    const flow = kind === 'return' || kind === 'sale' ? 'income' : kind === 'income' || kind === 'expense' || kind === 'refund' ? kind : null
    // A statement can be embedded inside a request, even when the
    // provider copies the whole message into request. Only use its clause.
    const embedded = data.type === 'mixed' || /[?？]/.test(input.message)
    // A fully itemized sale can be labelled mixed with a discount
    // instead of a task. Validate its figures together in ground().
    const receipt = data.type === 'mixed' && !request && operation === 'remember' && order?.quote === quote &&
      order.quantity && order.unit_price && order.total
    if (receipt && kind === 'percent') continue
    const promise = kind === 'unpaid' && !request && data.type === 'mixed' && data.operation === 'remember' &&
      data.facts.length === 1 && !/[?？]/.test(message) && statedAmount(quote, line(f.amount))
    if (embedded && quoted(quote, input.message) && !promise && !(receipt && f === order) && (request || kind !== 'tentative')) continue
    if (!flow && request && quoted(quote, request) && data.type === 'mixed') continue
    let about: string
    // Providers sometimes express a new Map branch as a rooted path.
    // Strip only its root marker. mapPath still checks every component.
    try { about = mapPath((line(f.about) || key).replace(/^(?:map:)?\//, '').replaceAll('_', '-')) }
    catch {
      if (!flow) continue
      about = mapPath(flow)
    }
    if (handover && kind === 'person' && f.action === 'add' && data.facts.some(other =>
        other.kind === 'person' && other.action === 'change' && other.about === f.about)) {
      const parent = about.slice(0, about.lastIndexOf('/'))
      if (input.context.pages.some(p => p.address === parent)) about = parent
    }
    if (kind === 'tentative') {
      if (quoted(message, quote)) notes.facts.push({ about, key: quote, quote, text: quote, kind: 'event',
        action: 'none', replaces: '', oldLine: '', confidence: 1, reason: 'Unconfirmed.' })
      continue
    }
    if ((kind === 'return' || kind === 'refund') && /\/(?:income|spending)$/.test(about)) {
      about = about.slice(0, about.lastIndexOf('/') + 1) + 'refunds'
    }
    const person = line(f.person) || (data.scope !== 'topic' && quoted(quote, subject) ? subject : '')
    // Older calls used "change" plus a turn-level correction even for
    // a separate purchase with its own date, currency and amount.
    const prior = flow && f.action === 'change' && correction && f.amount && f.currency && f.valid_from
      ? input.context.facts.find(old => old.id === resolve(line(f.replaces)) && old.flow === flow) : undefined
    const separate = prior && prior.amount !== minor(line(f.amount)) && prior.currency && prior.currency !== f.currency &&
      localDay(prior.validFrom) !== f.valid_from && period(quote, input.at, true)?.from === f.valid_from
    const intent = intents.find(a => a === f.action) ?? (separate ? 'new' : correction && !breakdown ? 'correction' :
      f.action === 'repeat' ? 'same' : f.action === 'change' ? 'detail' : undefined)
    const unitPrice = kind === 'sale' ? line(f.unit_price) : ''
    const legacy = f.unit_price === undefined && f.total === undefined && !f.quantity
    const total = kind === 'sale' ? line(f.total) : ''
    const countAndAmount = line(f.quantity) && line(f.amount)
    if (kind === 'sale' && !legacy && !total && !unitPrice && !countAndAmount) {
      notes.paymentIssue ??= 'total'
      continue
    }
    const item: Observation = {
      about, key, quote, text, kind: flow ? 'payment' : kind as Observation['kind'], flow,
      replaces: resolve(line(f.replaces)), intent: flow ? intent : undefined,
      action: f.action === 'remove' ? 'remove' : f.action === 'none' || intent === 'same' ? 'none' :
        f.action === 'change' || flow && (intent === 'detail' || intent === 'correction') ? 'change' : 'add',
      oldLine: line(f.oldLine, 8192), confidence: 1, reason: 'From your message.',
      person: person.replaceAll('_', ' '), role: line(f.role), currency: line(f.currency), amount: total || unitPrice || line(f.amount),
      validFrom: line(f.valid_from), validUntil: line(f.valid_until), when: line(f.when)
    }
    // For two people taking turns in one role, only the departure
    // can replace the existing holder's line. The successor is an addition.
    if (kind === 'person' && item.action === 'change' && person && item.oldLine && !quoted(item.oldLine, person) &&
        data.facts.some(other => other !== f && other.kind === 'person' && other.action === 'change' &&
          other.about === f.about && other.oldLine === f.oldLine && quoted(item.oldLine, line(other.person)))) {
      item.action = 'add'
      item.replaces = item.oldLine = ''
    }
    if (!flow && (item.action === 'change' || correction && !hasSchedule(item.text))) {
      const match = item.replaces ? input.context.facts.find(f => f.id === item.replaces) :
        input.context.facts.find(f => f.about === about && (f.text === item.oldLine || f.key === key && !hasSchedule(item.text)))
      if (match && match.kind !== 'payment' && match.kind !== 'undated' &&
          (!match.person || !item.person || quoted(match.person, item.person) || quoted(item.person, match.person))) {
        item.action = 'change'
        item.replaces = match.id
        item.oldLine = match.text
        item.key = match.key
        item.about = match.about
        const ordinal = message.match(/\b\d{1,2}(?:st|nd|rd|th)\b/i)
        if (ordinal && match.text.match(/\b\d{1,2}(?:st|nd|rd|th)\b/gi)?.length === 1) {
          item.quote = message
          item.text = match.text.replace(/\b\d{1,2}(?:st|nd|rd|th)\b/i, ordinal[0])
          item.kind = match.kind
        }
      }
    }
    const crossesPayment = !flow && input.context.facts.some(f => f.flow &&
      (f.id === item.replaces || f.text === item.oldLine)) && !item.amount
    if (crossesPayment) {
      item.replaces = ''
      item.oldLine = ''
      item.action = 'none'
    }
    if (!flow && item.action === 'change' && !item.replaces && !item.oldLine && !hasSchedule(item.text) &&
        !(kind === 'rate' && item.validFrom && item.validFrom > input.today)) item.action = 'add'
    const source = embedded && quoted(input.message, quote) ? quote : message
    const price = resolve(line(f.price))
    const checked = ground(item, { ...input, currency, message: source, language: query.language, singlePayment, oneParty, shared, singleFact: data.facts.length === 1,
      correction: intent === 'correction', quantity: line(f.quantity), returned: kind === 'return', sale: kind === 'sale', unitPrice, total, price })
    if (checked?.kind === 'unpaid' && !checked.person && checked.amount && f.action === 'keep' &&
        checked.about.endsWith('/spending') && !checked.replaces) {
      // A payerless estimate alone does not establish spending.
      checked.about = checked.about.slice(0, -'/spending'.length)
    }
    if (checked?.kind === 'unpaid' && data.type === 'correction' && checked.replaces) {
      // Moving a memory-only estimate must keep its verified amount.
      // An approved Map entry still requires the normal change workflow.
      const prior = input.context.facts.find(p => p.id === checked.replaces && p.kind === 'unpaid' && p.amount)
      const income = input.context.pages.find(p => p.address.endsWith('/income') && quoted(message, 'Income'))
      const target = income?.address ?? about
      if (prior && prior.about !== target && target.endsWith('/income') &&
          (!checked.amount || checked.amount === prior.amount) &&
          !input.context.pages.some(p => p.address === prior.about && quoted(p.text, prior.text))) {
        checked.about = target
        checked.text = prior.text
        checked.amount = prior.amount
        checked.currency = prior.currency
        checked.action = 'change'
      }
    }
    if (checked?.kind === 'payment' && checked.flow === 'income' && !checked.person &&
        data.scope === 'topic' && quoted(quote, subject)) {
      // A payerless estimate and its payout can share a unique named
      // topic even when the provider did not select the estimate ID.
      const topic = itemWords(subject)[0]
      const open = topic && topic.length >= 5 && (input.unpaid ?? []).filter(old =>
        !old.person && old.about.endsWith('/income') && itemWords(old.text).includes(topic))
      if (checked.replaces && query.matches?.includes(checked.replaces)) checked.settlementSubject = subject
      if (open && open.length === 1 && (!checked.replaces || checked.replaces === open[0]!.id)) {
        checked.replaces = open[0]!.id
        checked.settlementSubject ||= topic
      }
    }
    if (checked?.kind === 'payment' && checked.person && checked.amount && shared.length > 1) {
      const topic = subject && quoted(quote, subject) && !shared.some(name => quoted(subject, name)) ? ' — ' + subject : ''
      checked.text = checked.person + topic + ' — ' + display(checked.amount, checked.currency ?? '')
    }
    if (checked?.kind === 'payment' && !checked.person && data.scope === 'topic' && subject && checked.amount &&
        quoted(message, subject) && !quoted(quote, subject) && quoted(message, checked.text) && !/\d/.test(subject)) {
      checked.text = subject + ' — ' + display(checked.amount, checked.currency ?? '')
    }
    // A conflicting label can flag a unit we couldn't verify. Keep
    // the member's words instead of filling the gap with a default.
    if (checked && (!line(f.currency) || line(f.currency).toUpperCase() === currency)) markUsualCurrency(checked, currency)
    // Older "repeat" labels can describe a different item or a new
    // billing month. Only allow that interpretation with an actual
    // matching receipt. A stale pick must never create a payment.
    if (checked?.intent === 'same' && f.action === 'repeat' && input.context.facts.some(old =>
      old.id === resolve(line(f.replaces)) && old.kind === 'payment' && old.flow === checked.flow &&
      (old.person ?? null) === checked.person && old.amount === checked.amount &&
      (!old.currency || !checked.currency || old.currency === checked.currency))) checked.intent = 'repeat'
    if (!checked && flow && (intent === 'correction' || intent === 'same' || item.action === 'remove')) notes.paymentIssue = 'target'
    if (!checked && kind === 'sale') notes.paymentIssue ??= 'total'
    if (checked?.kind === 'event' && flow && !checked.amount && !f.quantity && f.action !== 'keep') notes.paymentIssue ??= 'amount'
    if (checked && (disputed && !checked.person && checked.kind !== 'payment' && checked.kind !== 'rate' ||
        crossesPayment || f.action === 'keep' && checked.kind !== 'payment' && checked.action === 'add' ||
        kind === 'unpaid' && data.facts.some(other => other.kind === 'return' || other.kind === 'event') &&
        !checked.amount && !checked.person)) checked.action = 'none'
    if (checked && (f.action !== 'repeat' || checked.action === 'none' ||
        checked.kind === 'payment' || checked.kind === 'undated')) notes.facts.push(checked)
  }
  // A same-party explanation of a refund belongs on that receipt, not
  // as an independent account of spending which the member can't review.
  const refund = notes.facts.find(f => f.flow === 'refund' && f.kind === 'payment')
  const detail = notes.facts.find(f => f.kind === 'detail' && f.action === 'none')
  if (refund?.person && detail && notes.facts.length === 2 && refund.person === detail.person &&
      !/\d/.test(detail.quote) && detail.about.endsWith('/spending') && message.endsWith(detail.quote)) {
    refund.text += ' — ' + detail.quote
    notes.facts = [refund]
    data.facts = data.facts.filter(f => f.quote !== detail.quote)
  }
  // Some providers echo older observations as well. Only ask about
  // missing current details, never about an unrelated prior turn.
  const current = (f: Record<string, unknown>) => {
    if (!data.type && !data.operation) return false
    const quote = line(f?.quote)
    return !/[?？]/.test(quote) && quoted(input.message, quote) && !quoted(request, quote)
  }
  const expected = transfers.filter(f => current(f) && !f.quantity &&
    !(f.action === 'keep' && notes.facts.some(item => item.kind === 'event' && item.flow && item.quote === f.quote)))
  if (expected.length > notes.facts.filter(f => f.kind === 'payment' || f.kind === 'undated' || needsDirection(f)).length) {
    notes.paymentIssue ??= 'details'
  }
  const fresh = data.facts.filter(f => current(f) && f.action !== 'repeat')
  const missed = fresh.find(f => !notes.facts.some(item => item.quote === line(f.quote)))
  if (missed && notes.facts.length < fresh.length) notes.missingFact = line(missed.quote).slice(0, 100)
  // Keep the member's other clauses available for recall even if the
  // classifier misses a fact. Never turn the paragraph into a Map line.
  if (data.type) notes.summary = (data.type === 'statement' && !/[?？]/.test(message) && (notes.facts.length || disputed)
    ? message : [...new Set(notes.facts.map(f => f.quote))].join(' ')).slice(0, 360)
  return notes
}

export async function extract(ai: Provider, input: Input, signal?: AbortSignal) {
  const { today, context, message, recent, currency } = input
  const known = context.facts.map(({ about, key, kind, text, person, flow, validFrom, amount }, i) =>
    ({ id: String(i + 1), about, key: flow ? '' : key, kind, flow, person, text,
      day: (flow || kind === 'event' && amount) && kind !== 'undated' ? localDay(validFrom) : undefined,
      ...(flow === 'income' && amount?.startsWith('-') && { returned: true }) }))
  const pending = input.confirmations ?? []
  const payments = pending.map((s, i) => ({ id: String(i + 1), payment: s.afterText, countedOnce: s.status === 'repeat' }))
  const data = { today, currency, pages: context.pages, known, recent: recent.slice(-3), message,
    ...(payments.length && { payments }) }
  const decision = choice('same', 'new', 'unclear')
  const direction = context.facts.some(needsDirection) ?
    'For an explicit answer about who paid, return income or expense with the unconfirmed event ID in replaces.\n' : ''
  const prompt = instruction +
    (input.money || input.deal ? 'Label each payment and open amount separately. Extract the person, job, prices and rules as independent facts without repeating a payment or debt in their text or quotes.\n' : '') +
    'For a promised payout use unpaid on Income, never Spending. Refile an estimate on correction and select its ID when it lands. A refund with an explanation is one receipt. A currency-only follow-up refers to the last transfer unless another is named. Give a future price its next effective date.\n' +
    'Use kind currency for an explicit main currency including money mostly in one currency, never preference. Quote the main clause, set its ISO code and omit exceptions. For a payment with no stated unit or default, include an explicit Map currency preference as kind currency, action keep, with its exact page and quote. Never infer a preference from prices or transfers.\n' +
    (pending.length ? 'For each possible duplicate in payments use same or new only for an explicit answer about that payment, otherwise unclear. Keep separate facts and corrections in facts.\n' : '')
  const shape = !pending.length ? schema : object({ ...schema.properties, ...(pending.length === 1
    ? { confirmation: decision }
    : { confirmations: { type: 'array', items: object({ id: string, decision }) } }) })
  const labels = JSON.parse(await ai.complete('memory', prompt + direction + JSON.stringify(data), shape, signal))
  if (input.trace) input.trace.labels = structuredClone(labels)
  // The plugins own these observations. Remove them before the memory
  // payment parser can turn them into cards, corrections or follow-ups.
  const owner = (f: Record<string, unknown>) => input.money && ['income', 'expense', 'refund', 'return', 'sale'].includes(line(f?.kind)) ? 'money'
    : input.deal && f?.kind === 'unpaid' ? 'deals' : ''
  // Match each proposal once. Equal amounts can belong to different people.
  // If the calls disagree (e.g. gross vs net), don't add another amount for
  // that plugin. An independent debt or payment can still be recovered.
  const sent = input.amounts ?? []
  const covered = new Set<Record<string, unknown>>()
  const disputed = new Set<string>()
  const facts: Record<string, unknown>[] = Array.isArray(labels?.facts) ? labels.facts : []
  const seen = new Set<string>()
  for (const f of facts) {
    if (!owner(f)) continue
    const key = JSON.stringify([f.kind, f.person, f.amount, f.quote, f.when])
    if (seen.has(key)) covered.add(f)
    seen.add(key)
  }
  if (input.resume) {
    for (const f of facts) {
      // Some providers quote the one-word clarification instead of the
      // receipt. Ground the label against the original message in either case.
      if (line(f.quote) === input.resume && !quoted(input.message, input.resume)) {
        f.text = f.quote = input.message
      }
    }
  }
  for (const { plugin, amount, party, planned } of sent) {
    const matches = facts.filter(f => (owner(f) === plugin || planned && f?.kind === 'unpaid') && !covered.has(f) &&
      minor(line(f.amount) || line(f.total)) === amount)
    // The classifier may only return the other payer's clause.
    const match = matches.find(f => party && line(f.person).toLowerCase() === party.toLowerCase()) ??
      matches.find(f => !party || !line(f.person) || !quoted(input.message, party) || !quoted(input.message, line(f.person)))
    if (match) covered.add(match)
    else if (!numbers(input.message).some(n => n.amount === amount)) disputed.add(plugin)
  }
  const handled = (f: Record<string, unknown>) => {
    const plugin = owner(f)
    if (plugin) return !input.missed || disputed.has(plugin) || covered.has(f)
    return sent.length && ['detail', 'event', 'person'].includes(line(f?.kind)) &&
      numbers(line(f.text)).some(n => sent.some(s => s.amount === n.amount))
  }
  const separate = (input.money || input.deal) && facts.some(handled)
  if (separate) labels.facts = facts.filter(f => !handled(f))
  const fix = input.money && labels?.type === 'correction' && !sent.length && facts.length === 1 &&
    facts[0]?.kind === 'income' && facts[0]?.action !== 'remove'
    ? facts[0] : undefined
  const correction = fix && { person: line(fix.person), amount: line(fix.amount) }
  const request = labels?.type === 'mixed' && line(labels.request, 4000)
  const task = request && request !== input.message && input.message.includes(request) ? request : undefined
  // A plugin can accept a plain decimal even if the member wrote 1k
  // or attached a currency code. Require the exact expanded amount in
  // the label before normalizing the quoted clause for the usual checks.
  if (input.missed && Array.isArray(labels?.facts)) {
    for (const f of labels.facts) {
      if (!owner(f) || !line(f.amount) || !input.message.includes(line(f.quote))) continue
      const expand = (text: string) => text.replace(/(?<![\d.,])(\d+)(k|[a-z]{3})\b/gi, (part, n, unit) => {
        if (unit.toLowerCase() === 'k') return minor(n + '000') === minor(f.amount) ? n + '000' : part
        return minor(n) === minor(f.amount) && currencies(part).length ? n + ' ' + unit.toUpperCase() : part
      })
      const quote = expand(line(f.quote))
      if (quote === f.quote) continue
      input = { ...input, message: input.message.replace(f.quote, quote) }
      f.quote = quote
      f.text = expand(line(f.text))
    }
  }
  const notes = parseNotes(labels, input)
  // The default summary includes the whole statement, even clauses whose
  // receipt is waiting for review or may be declined later.
  if (separate) notes.summary = [...new Set(notes.facts.map(f => f.quote))].join(' ').slice(0, 360)
  if (pending.length && !notes.secret) {
    // Bind decisions to the exact candidates shown, even if a different
    // window accepts a card while the provider is working.
    notes.confirmations = pending.map((s, i) => {
      const picked = Array.isArray(labels.confirmations)
        ? labels.confirmations.filter((v: { id?: string }) => v?.id === String(i + 1)) : undefined
      const value = picked ? picked.length === 1 && picked[0].decision : labels.confirmation
      // The classifier can echo the questioned sale on the answer to
      // "same or new". Its amount is already in the stored snapshot.
      const sale = labels.facts?.length === 1 && labels.facts[0]
      if (pending.length === 1 && (value === 'same' || value === 'new') && notes.paymentIssue === 'total' &&
          sale?.kind === 'sale' && !sale.person && !sale.when && line(sale.total) &&
          !statedAmount(input.message, sale.total) && statedAmount(s.afterText, sale.total)) {
        delete notes.paymentIssue
        delete notes.missingFact
      }
      return { id: s.id, decision: value === 'new' || value === 'same' ? value : 'unclear' }
    })
  }
  return { notes, task, correction }
}
