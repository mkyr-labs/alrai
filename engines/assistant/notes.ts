import type { Provider } from '@alrai/ai'
import { mapPath, terms } from '@alrai/kit'
import { ground, mentionsToday, quoted, type Context, type Notes, type Observation, type Query } from '@alrai/memory'

const string = { type: 'string' }
const choice = (...values: string[]) => ({ ...string, enum: values })
const object = (properties: Record<string, object>) => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties
})
const kinds = choice('detail', 'person', 'rate', 'income', 'expense', 'unpaid', 'ending', 'percent', 'currency', 'event', 'preference', 'decision', 'pattern')
const operations = choice('remember', 'recall', 'income', 'expense', 'percent', 'status')
const actions = choice('add', 'change', 'remove', 'repeat', 'none')
const classify = object({
  summary: string, type: choice('statement', 'question'),
  operation: choice('income', 'expense', 'percent', 'status', 'lookup'), from: string, until: string, subject: string
})

const routing = `Summarize the message, then classify. Compact JSON.
type: statement for new information or corrections, question for requests for information.
operation: income (sum payments received), expense (sum money spent), percent (calculate a share), status (ask if saved), lookup (other).
from and until: inclusive requested period (YYYY-MM-DD or ""). subject: person or company name if named, otherwise "".\n`

const proposal = object({
  facts: { type: 'array', items: object({
    quote: string, text: string, kind: kinds, amount: string, currency: string, valid_from: string, valid_until: string,
    person: string, role: string
  }) }
})
const instruction = `Extract each current fact in the member message. Compact JSON. Absent fields "". Questions alone give no facts.
quote: exact clause, including numbers and dates. text: concise fact with subject, purpose and units. Include names and roles. Ignore negated or obsolete values.
kind: rate for agreed prices and recurring costs. Only actual transfers count as expense (purchased) or income (received). unpaid for debts, ending for terminated relationships. Also person, currency, percent, preference, detail.
amount: numeric string. currency: ISO if stated. valid_from: payment/effective date YYYY-MM-DD. valid_until: exclusive expiry only if stated. person: name or organization.\n`

const placement = (count: number) => object({
  facts: { type: 'array', minItems: count, maxItems: count, items: object({
    about: string, key: string,
    action: actions, replaces: string, oldLine: string
  }) }
})
const file = `File each new observation in order. Compact JSON. Never copy unrelated known facts.
about: map:address or propose one. key: specific stable property slug.
action: add unless repeating (repeat), correcting or ending (change), retracting (remove). replaces: ID of same property or "". oldLine: exact line ONLY for corrections without ID.\n`

const transfers = object({ events: { type: 'array', items: object({
  event: string, effect: choice('spent', 'received', 'price', 'other')
}) } })
const verify = `For each quoted amount describe the event, then classify it from the writer's perspective.
spent = writer bought something or actually paid money out.
received = writer actually got money.
price = agreed price, recurring fee, or rate without actual payment.
other = debt, gift or no actual payment. Compact JSON.\n`

// A price is not proof of a transaction. Require the model to identify
// the transfer separately, without access to previous amounts or totals.
async function checkPayments(ai: Provider, { message, today }: Input, rows: { kind: string, quote: string, valid_from: string }[], signal?: AbortSignal) {
  const money = rows.filter(f => ['rate', 'income', 'expense'].includes(f.kind))
  if (!money.length) return
  const quotes = money.map(f => f.quote)
  const { events } = JSON.parse(await ai.complete('memory', verify + JSON.stringify({ message, quotes }), transfers, signal))
  for (const [i, row] of money.entries()) {
    const event = events[i]
    // The verification may quote the whole sentence or paraphrase it.
    // Agreement confirms the classification only. Amount and date must
    // still pass the independent checks on the member's original quote.
    const agrees = row.kind === 'income' && event?.effect === 'received' ||
      row.kind === 'expense' && event?.effect === 'spent'
    if (agrees) continue
    // A rate alone must not become a cash transfer on the strength of
    // a conflicting interpretation of the same words.
    const excerpt = line(event?.event)
    const dated = row.valid_from && (row.valid_from !== today || mentionsToday(message) || message.includes(today))
    if (row.kind === 'rate' && !dated && !quoted(row.quote, excerpt)) continue
    if (!excerpt || !/\d/.test(excerpt) || !quoted(message, excerpt) ||
        !(quoted(row.quote, excerpt) || quoted(excerpt, row.quote))) {
      if (row.kind !== 'rate') row.kind = 'detail'
      continue
    }
    row.kind = event.effect === 'price' ? 'rate' : event.effect === 'received' ? 'income' :
      event.effect === 'spent' ? 'expense' : 'detail'
  }
}

const single = object({ property: string, value: string, action: choice('add', 'change', 'repeat', 'ignore') })
const fallback = `What property of the member does the message describe? Extract a short property name, the current value and an action. Use add for new information, change for a different value of a known property, repeat for an identical one, ignore for questions or small talk. Compact JSON.\n`

interface Input {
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
  facts: Record<string, string>[], summary?: string, usedFacts?: string[], usedPages?: string[]
}, input: Input): Notes {
  if (!Array.isArray(data?.facts)) throw new Error('Invalid memory response.')
  const resolve = (ref: string) => input.context.facts[Number(ref) - 1]?.id ?? ref
  const operation = data.operation ?? (data.facts.length ? 'remember' : 'recall')
  if (!operations.enum.includes(operation)) throw new Error('Invalid memory operation.')
  const query: Query = { operation, from: line(data.from), until: line(data.until), subject: line(data.subject) }
  const notes: Notes = {
    query, facts: [], summary: line(data.summary) || (operation === 'remember' ? input.message.slice(0, 360) : ''),
    usedFacts: Array.isArray(data.usedFacts) ? data.usedFacts.map((ref: string) => resolve(ref)) : [],
    usedPages: Array.isArray(data.usedPages) ? data.usedPages : []
  }
  for (const f of operation === 'remember' ? data.facts.slice(0, 12) : []) {
    if (!f || !actions.enum.includes(line(f.action))) continue
    const kind = line(f.kind)
    if (!kinds.enum.includes(kind)) continue
    const key = line(f.key), quote = line(f.quote), text = line(f.text)
    if (!key || !text || !quote || !line(f.about).startsWith('map:')) continue
    let about: string
    try { about = mapPath(line(f.about)) } catch { continue }
    const flow = kind === 'income' || kind === 'expense' ? kind : null
    const item: Observation = {
      about, key, quote, text, kind: flow ? 'payment' : kind as Observation['kind'], flow,
      replaces: resolve(line(f.replaces)), action: f.action === 'repeat' ? 'none' : f.action as Observation['action'],
      oldLine: line(f.oldLine, 8192), confidence: 1, reason: 'From your message.',
      person: line(f.person).replaceAll('_', ' '), role: line(f.role), currency: line(f.currency), amount: line(f.amount),
      validFrom: line(f.valid_from), validUntil: line(f.valid_until)
    }
    const checked = ground(item, input)
    if (checked) notes.facts.push(checked)
  }
  return notes
}

export async function extract(ai: Provider, input: Input, signal?: AbortSignal) {
  const { today, context, message, currency } = input
  const data = { today, currency, message }
  const plan = JSON.parse(await ai.complete('memory', routing + JSON.stringify(data), classify, signal))
  if (Array.isArray(plan.facts)) return parseNotes(plan, input)
  if (plan.type === 'question') {
    // A broad topic can appear in the subject field. Only a named party
    // should limit a total to that party's transactions.
    const name = line(plan.subject).toLowerCase()
    const recognized = name && context.facts.some(f =>
      f.person?.toLowerCase() === name || f.person?.toLowerCase().startsWith(name + ' '))
    if (name && !recognized && (plan.operation === 'income' || plan.operation === 'expense')) {
      const prompt = 'Does the question limit the result to one specific person or company? Return their exact name, or "" for a category or general total.\n'
      const scope = JSON.parse(await ai.complete('memory', prompt + message, object({ name: string }), signal))
      plan.subject = line(scope.name)
    }
    return parseNotes({ ...plan, operation: plan.operation === 'lookup' ? 'recall' : plan.operation, facts: [], summary: '' }, input)
  }
  // Determine amounts and quotes without showing the model unrelated history.
  const result = JSON.parse(await ai.complete('memory', instruction + JSON.stringify(data), proposal, signal))
  const observations = result.facts.slice(0, 8).filter((f: {kind: string, quote: string}) =>
    !['income', 'expense', 'rate'].includes(f.kind) || /\d/.test(f.quote))
  const words = new Set(terms(message + ' ' + plan.summary).filter(w => w.length >= 4))
  const known = context.facts.map(({ about, kind, key, text }, i) => ({ id: String(i + 1), kind, about, key, text }))
    .filter(f => terms(f.text + ' ' + f.key).some(w => words.has(w))).slice(0, 6)
  const pages = context.pages.map(p => p.address)
  if (result.facts.length && !observations.length) return parseNotes({ operation: 'remember', facts: [] }, input)
  if (!observations.length) {
    // When the small model only summarized a statement, let it choose
    // whether to retain the original sentence without rewriting it.
    const row = JSON.parse(await ai.complete('memory', fallback + JSON.stringify({ pages, known, message }), single, signal))
    const source = row.action === 'add' ? undefined : known.find(f =>
      f.key.toLowerCase() === line(row.property).toLowerCase()) ?? (known.length === 1 ? known[0] : undefined)
    const facts = row.action === 'ignore' || source?.kind === 'payment' ? [] : [{
      action: source ? row.action : 'add', replaces: source?.id ?? '', about: source?.about ?? 'map:notes',
      key: source?.key ?? row.property, kind: source?.kind ?? 'detail',
      quote: line(row.value) && quoted(message, row.value) ? row.value : message, text: message
    }]
    return parseNotes({ operation: 'remember', facts }, input)
  }
  await checkPayments(ai, input, observations, signal)
  const request = { pages, known, observations: observations.map(({ text, kind }: Observation) => ({ kind, text })) }
  const filed = JSON.parse(await ai.complete('memory', file + JSON.stringify(request), placement(observations.length), signal))
  const facts = observations.map((f: Observation, i: number) => {
    const row = { ...filed.facts[i], ...f }
    if (row.about === 'map:address' && !pages.includes(row.about)) row.about = 'map:notes'
    const branch = row.kind === 'income' ? 'income' : row.kind === 'expense' ? 'spending' : ''
    const address = 'map:business/finance/' + branch
    if (branch && pages.includes(address)) row.about = address
    return row
  })
  return parseNotes({ operation: 'remember', facts }, input)
}
