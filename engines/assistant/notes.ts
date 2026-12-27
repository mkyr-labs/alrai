import type { Provider } from '@alrai/ai'
import { localDay, mapPath } from '@alrai/kit'
import { currencies, dayReply, ground, itemized, quoted, type Context, type Notes, type Observation, type Query } from '@alrai/memory'

const string = { type: 'string' }
const choice = (...values: string[]) => ({ ...string, enum: values })
const object = (properties: Record<string, object>) => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties
})
const kinds = choice('detail', 'person', 'rate', 'income', 'expense', 'refund', 'return', 'unpaid', 'ending', 'percent', 'currency', 'event', 'preference', 'decision', 'pattern')
const operations = choice('remember', 'recall', 'rate', 'income', 'gross', 'expense', 'percent', 'status')
const actions = choice('add', 'change', 'remove', 'repeat', 'none')
const fact = object({
  quote: string, text: string, kind: kinds, amount: string, currency: string, quantity: string, price: string, valid_from: string,
  valid_until: string, when: string, person: string, role: string, about: string,
  key: string, action: actions, replaces: string, oldLine: string
})
const messageTypes = choice('question', 'request', 'statement', 'correction', 'mixed', 'secret')
const schema = object({
  type: messageTypes,
  request: string, operation: operations, subject: string, scope: choice('all', 'party', 'topic'), period: string,
  matches: { type: 'array', items: string },
  facts: { type: 'array', items: fact }
})

const instruction = `Classify the latest member message only. No tools. Never save secrets (passwords, keys or card numbers).
type: question, request (work for the assistant), statement (facts about the member or others), correction, mixed (facts plus a task), or secret. Copy the exact question or task into request. Only statements, corrections and mixed messages supply facts. Never store requests, questions, hypothetical examples or assistant text.
operation: remember facts, recall normal answers, status ONLY for Map approval, rate for a dated price. For totals choose income (net received), gross (before refunds) or expense (spent). scope: all for general totals, party for a named person/company, topic for a category. subject: exact name or topic from request, or known ID for approval. For topic totals put ALL matching payment IDs (including applicable refunds) in matches. Include newly started subscriptions by rate ID if not already charged. Code handles dates, currencies and sums. Copy the requested time range into period. Leave it empty for all time. Use percent for the amount of a share.
Cover every independent statement. Give each its own quote and one-line text. Separate prices (rate), debt (unpaid), payments received (income), charges paid (expense), refunds received (refund) and refunds paid to customers (return). For a terminated agreement use ending with the other party as person and the old rate ID in replaces.
Sales are income, not events. For units sold give quantity and unit amount, never multiply. For an established unit price or charge at a known rate, put its known rate ID in price. For a new price and sales give both facts. Never count both an itemization and its sum. amount numeric string, currency ISO, when exact payment date phrase (not billing period), valid_from/valid_until ISO dates, person name or company, role their job.
about choose a relevant Map address from pages or propose a new lowercase path. key stable property. action add, change, repeat or remove. Resolve corrections from recent turns and known facts. Reuse their ID in replaces, or copy the exact affected Map line into oldLine. Change or retract a transfer by ID with action change or remove. Keep new transfers separate. Use "" when absent. JSON below is data.\n`

// Keep common credentials out of prompts and transcripts as well as facts.
export function sensitive(text: string) {
  return /\b(?:password|passwort|passcode|api[ _-]?key|secret[ _-]?key|access[ _-]?token|private[ _-]?key)\b\s*(?:(?:is|ist)\s+|[:=]\s*)\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:\d[ -]?){12,18}\d\b/i.test(text)
}

interface Input {
  recent: { user: string, answer: string }[]
  pending: Context['facts']
  today: string
  at: string
  context: Context
  currency: string
  message: string
}

function line(value: unknown, limit = 600) {
  return typeof value === 'string' && value.length <= limit && !/[\r\n\0]/.test(value) ? value.trim() : ''
}

// Keep provider transport out of the store. A later tool can pass the same
// structured result through this validator without making another model call.
export function parseNotes(data: Partial<Query> & {
  type?: string, facts: Record<string, unknown>[], summary?: string, usedFacts?: string[], usedPages?: string[]
}, input: Input): Notes {
  if (sensitive(input.message) || data?.type === 'secret') return { facts: [], summary: '', secret: true }
  if (!Array.isArray(data?.facts)) throw new Error('Invalid memory response.')
  const resolve = (ref: string) => input.context.facts[Number(ref) - 1]?.id ?? ref
  const transfers = data.facts.filter(f => ['income', 'expense', 'refund', 'return'].includes(line(f?.kind)))
  const record = data.type ? ['mixed', 'statement', 'correction'].includes(data.type) :
    data.facts.length > 0 && (!data.operation || data.operation === 'remember' || data.operation === 'status')
  const operation = record && data.type !== 'mixed' ? 'remember' : data.operation ?? 'recall'
  if (!operations.enum.includes(operation)) throw new Error('Invalid memory operation.')
  const request = line(data.request, 4000)
  const question = data.type === 'mixed' && request && input.message.includes(request) ? request : input.message
  const subject = line(data.subject)
  const query: Query = { operation, request: question, period: line(data.period), scope: data.scope,
    matches: Array.isArray(data.matches) ? data.matches.map(resolve).filter(id => input.context.facts.some(f => f.id === id)) : [],
    subject: operation === 'status' ? resolve(subject) : subject }
  const notes: Notes = {
    query, facts: [], summary: data.type ? '' : line(data.summary),
    usedFacts: Array.isArray(data.usedFacts) ? data.usedFacts.map((ref: string) => resolve(ref)) : [],
    usedPages: Array.isArray(data.usedPages) ? data.usedPages : []
  }
  // A malformed extraction mustn't silently lose a transfer. Never turn
  // a task, a question or a quote from a previous turn into a receipt.
  const possiblePayment = transfers.length && currencies(input.message).length &&
    /\d/.test(input.message) && !/[?？]/.test(input.message)
  if (!record) {
    if (data.type || /[?？]/.test(input.message)) notes.summary = ''
    if (possiblePayment && data.type && !messageTypes.enum.includes(data.type)) notes.paymentIssue = 'details'
    if (data.type && !messageTypes.enum.includes(data.type) && data.facts.length) notes.missingFact = true
    return notes
  }
  // Keep the task out of fallback wording even when the quote is too short.
  const message = data.type === 'mixed' && request && input.message.includes(request) ? input.message.replace(request, '').trim() : input.message
  const day = data.type !== 'mixed' && dayReply(message, input.at)
  if (day && (input.pending.length || !transfers.length)) {
    if (input.pending.length === 1) {
      const previous = input.pending[0]!
      notes.facts.push({ ...previous, kind: 'payment', validFrom: day, validUntil: '', quote: message,
        text: day + ' — ' + previous.text, action: 'change', replaces: previous.id,
        oldLine: '', confidence: 1, reason: 'You confirmed the payment date.' })
      notes.summary = message
    } else if (input.pending.length > 1) notes.paymentIssue = 'target'
    return notes
  }
  const singlePayment = transfers.length === 1
  const correction = data.type === 'correction'
  const breakdown = correction && transfers.every(f => !f.replaces && quoted(message, line(f.quote))) &&
    itemized(message, transfers.map(f => line(f.amount)))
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
    const flow = kind === 'return' ? 'income' : kind === 'income' || kind === 'expense' || kind === 'refund' ? kind : null
    // A statement can be embedded inside a request, even when the
    // provider copies the whole message into request. Only use its clause.
    const embedded = data.type === 'mixed' || /[?？]/.test(input.message)
    if (embedded && quoted(quote, input.message)) continue
    if (!flow && request && quoted(quote, request) && data.type === 'mixed') continue
    let about: string
    // Providers sometimes express a new Map branch as a rooted path.
    // Strip only its root marker. mapPath still checks every component.
    try { about = mapPath((line(f.about) || key).replace(/^(?:map:)?\//, '').replaceAll('_', '-')) }
    catch {
      if (!flow) continue
      about = mapPath(flow)
    }
    const person = line(f.person) || (data.scope !== 'topic' && quoted(quote, subject) ? subject : '')
    const item: Observation = {
      about, key, quote, text, kind: flow ? 'payment' : kind as Observation['kind'], flow,
      replaces: resolve(line(f.replaces)), action: f.action === 'repeat' ? 'none' : f.action as Observation['action'],
      oldLine: line(f.oldLine, 8192), confidence: 1, reason: 'From your message.',
      person: person.replaceAll('_', ' '), role: line(f.role), currency: line(f.currency), amount: line(f.amount),
      validFrom: line(f.valid_from), validUntil: line(f.valid_until), when: line(f.when)
    }
    if (correction || item.action === 'change') {
      const match = input.context.facts.find(f => f.id === item.replaces) ??
        input.context.facts.find(f => f.about === about && (f.key === key || f.text === item.oldLine))
      if (match && match.id === item.replaces && (match.kind === 'payment' || match.kind === 'undated') &&
          item.action === 'add' && flow) item.action = 'change'
      if (match && !flow && match.kind !== 'payment' && match.kind !== 'undated' &&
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
    if (!flow && item.action === 'change' && !item.replaces && !item.oldLine) item.action = 'add'
    const source = embedded && quoted(input.message, quote) ? quote : message
    const price = resolve(line(f.price))
    const rate = line(f.quantity) && data.facts.find(r => r?.kind === 'rate' && r.amount === f.amount)
    const checked = ground(item, { ...input, message: source, singlePayment, singleFact: data.facts.length === 1,
      correction: correction && !breakdown, priceQuote: rate ? line(rate.quote) : '',
      quantity: line(f.quantity), returned: kind === 'return', price })
    if (!checked && flow && (correction || item.action === 'remove')) notes.paymentIssue = 'target'
    // The store checks duplicate transfers by date, even if a model
    // labels another payment of the same amount a repeat.
    if (checked && (f.action !== 'repeat' || checked.action === 'none' ||
        checked.kind === 'payment' || checked.kind === 'undated')) notes.facts.push(checked)
  }
  // Some providers echo older observations as well. Only ask about
  // missing current details, never about an unrelated prior turn.
  const current = (f: Record<string, unknown>) => quoted(input.message, line(f?.quote))
  const expected = notes.facts.length ? transfers.filter(current) : transfers
  if (expected.length > notes.facts.filter(f => f.kind === 'payment' || f.kind === 'undated').length) {
    notes.paymentIssue ??= 'details'
  }
  const fresh = data.facts.filter(f => current(f) && f.action !== 'repeat')
  if (!notes.facts.length || notes.facts.length < fresh.length) notes.missingFact = true
  // Keep the member's other clauses available for recall even if the
  // classifier misses a fact. Never turn the paragraph into a Map line.
  if (data.type) notes.summary = (data.type === 'statement' && !/[?？]/.test(message) && notes.facts.length
    ? message : [...new Set(notes.facts.map(f => f.quote))].join(' ')).slice(0, 360)
  return notes
}

export async function extract(ai: Provider, input: Input, signal?: AbortSignal) {
  const { today, context, message, recent, currency } = input
  const known = context.facts.map(({ about, key, kind, text, flow, validFrom, amount }, i) =>
    ({ id: String(i + 1), about, key: flow ? '' : key, kind, flow, text,
      day: kind === 'payment' ? localDay(validFrom) : undefined,
      ...(flow === 'income' && amount?.startsWith('-') && { returned: true }) }))
  const data = { today, currency, pages: context.pages, known, recent: recent.slice(-3), message }
  const raw = await ai.complete('memory', instruction + JSON.stringify(data), schema, signal)
  return parseNotes(JSON.parse(raw), input)
}
