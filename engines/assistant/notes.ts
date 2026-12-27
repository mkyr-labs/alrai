import type { Provider } from '@alrai/ai'
import { mapPath, terms } from '@alrai/kit'
import { ground, quoted, type Context, type Notes, type Observation, type Query } from '@alrai/memory'

const string = { type: 'string' }
const choice = (...values: string[]) => ({ ...string, enum: values })
const object = (properties: Record<string, object>) => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties
})
const kinds = choice('detail', 'person', 'rate', 'income', 'expense', 'refund', 'unpaid', 'ending', 'percent', 'currency', 'event', 'preference', 'decision', 'pattern')
const operations = choice('remember', 'recall', 'income', 'expense', 'percent', 'status')
const actions = choice('add', 'change', 'remove', 'repeat', 'none')
const schema = (pages: string[]) => object({
  summary: string, type: choice('statement', 'question', 'task', 'correction', 'mixed', 'secret', 'income_total', 'expense_total', 'percent', 'status'),
  facts: { type: 'array', items: object({
    quote: string, kind: kinds, text: string, amount: string, currency: string, valid_from: string,
    valid_until: string, person: string, role: string, about: pages.length ? choice(...pages, '') : string,
    key: string, action: actions, replaces: string, oldLine: string
  }) }
})

const instruction = `Summarize what the member just said in one sentence. Classify their latest message, without answering it. Use known facts and recent history ONLY to resolve references. No tools. Never save secrets, passwords, keys, or card numbers.
type: statement for new facts about the member or other people, correction for changes, task ONLY for asking the assistant to do work, mixed for both a fact and a task. For questions choose income_total (sum received), expense_total (sum spent), percent (calculate a share), status (ask if saved) or question.
Questions and tasks MUST have facts=[]. Never extract from previous messages. Extract every separate fact from every clause, including schedules. For mixed extract only the stated fact.
quote: exact words including dates and units. text: concise independent fact. Resolve follow-ups from history.
kind: agreed or recurring price = rate. Actual transfers only: income received, expense paid, refund returned. Debts are unpaid. Other kinds include person, preference, detail, ending, percent, currency.
amount: numeric string. currency: ISO. valid_from and valid_until: ISO date or "". person: name or company. role: their role.
about: choose a relevant Map page. For a new topic use a short lowercase page name when possible. key: specific stable property. action: add, change, repeat or remove. replaces: ID of same property. oldLine: exact line if no ID. Absent fields "". Compact JSON.\n`

// Keep common credentials out of prompts and transcripts as well as facts.
export function sensitive(text: string) {
  return /\b(?:password|passwort|passcode|api[ _-]?key|secret[ _-]?key|access[ _-]?token|private[ _-]?key)\b\s*(?:(?:is|ist)\s+|[:=]\s*)\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:\d[ -]?){12,18}\d\b/i.test(text)
}

interface Input {
  recent: { user: string, answer: string }[]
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
  type?: string, facts: Record<string, string>[], summary?: string, usedFacts?: string[], usedPages?: string[]
}, input: Input): Notes {
  if (!Array.isArray(data?.facts)) throw new Error('Invalid memory response.')
  const resolve = (ref: string) => input.context.facts[Number(ref) - 1]?.id ?? ref
  const record = data.type ? ['statement', 'correction', 'mixed'].includes(data.type) : data.facts.length > 0
  const command = data.type === 'expense_total' ? 'expense' : data.type === 'income_total' ? 'income' :
    data.type === 'percent' || data.type === 'status' ? data.type : 'recall'
  const operation = record ? 'remember' : data.operation ?? command
  if (!operations.enum.includes(operation)) throw new Error('Invalid memory operation.')
  const query: Query = { operation, from: line(data.from), until: line(data.until), subject: line(data.subject) }
  const notes: Notes = {
    query, facts: [], summary: data.type ? '' : line(data.summary),
    usedFacts: Array.isArray(data.usedFacts) ? data.usedFacts.map((ref: string) => resolve(ref)) : [],
    usedPages: Array.isArray(data.usedPages) ? data.usedPages : []
  }
  if (sensitive(input.message) || data.type === 'secret') return { facts: [], summary: '', secret: true }
  for (const f of record ? data.facts.slice(0, 12) : []) {
    if (!f || !actions.enum.includes(line(f.action))) continue
    const kind = line(f.kind)
    if (!kinds.enum.includes(kind)) continue
    const key = line(f.key) || line(f.person) || kind
    const text = line(f.text)
    let quote = line(f.quote)
    // A paraphrased quote can never introduce a value. Re-anchor a single
    // stated amount in the original message before checking units and dates.
    if (!quoted(input.message, quote) && data.type === 'statement' && data.facts.length === 1 &&
        line(f.amount) && quoted(input.message, line(f.amount)) && input.message.length <= 360) quote = input.message
    if (!key || !text || !quote || sensitive(text) || quote.endsWith('?') || (input.message.trimEnd().endsWith('?') && data.type !== 'mixed' && quoted(quote, input.message))) continue
    let about: string
    const proposed = line(f.about) || key
    try { about = mapPath(proposed.replace(/^map:/, '').toLowerCase().replace(/[^\p{L}\p{N}/]+/gu, '-').replace(/^-|-$/g, '')) }
    catch { continue }
    const flow = kind === 'income' || kind === 'expense' || kind === 'refund' ? kind : null
    const item: Observation = {
      about, key, quote, text, kind: flow ? 'payment' : kind as Observation['kind'], flow,
      replaces: resolve(line(f.replaces)), action: f.action === 'repeat' ? 'none' : f.action as Observation['action'],
      oldLine: line(f.oldLine, 8192), confidence: 1, reason: 'From your message.',
      person: line(f.person).replaceAll('_', ' '), role: line(f.role), currency: line(f.currency), amount: line(f.amount),
      validFrom: line(f.valid_from), validUntil: line(f.valid_until)
    }
    if (data.type === 'correction' || item.action === 'change') {
      const match = input.context.facts.find(f => f.key === key && f.about === about) ??
        input.context.facts.find(f => f.id === item.replaces) ??
        (data.type === 'correction' ? input.context.facts.find(f => f.about === about) : undefined)
      if (match && !flow && match.kind !== 'payment' && match.kind !== 'undated' &&
          (match.key === key || match.text === item.oldLine || match.id === item.replaces && match.kind === item.kind || match.person && item.person && quoted(match.person, item.person))) {
        item.action = 'change'
        item.replaces = match.id
        item.oldLine = match.text
        item.key = match.key
        item.about = match.about
        const ordinal = quote.match(/\b\d{1,2}(?:st|nd|rd|th)\b/i)
        if (ordinal && match.text.match(/\b\d{1,2}(?:st|nd|rd|th)\b/gi)?.length === 1) {
          if (!quoted(input.message, ordinal[0])) continue
          item.quote = input.message
          item.text = match.text.replace(/\b\d{1,2}(?:st|nd|rd|th)\b/i, ordinal[0])
          item.kind = match.kind
        }
      }
    }
    const checked = ground(item, input)
    if (checked) notes.facts.push(checked)
  }
  if (data.type && record && notes.facts.length) notes.summary = notes.facts.map(f => f.quote).join(' ').slice(0, 360)
  return notes
}


export async function extract(ai: Provider, input: Input, signal?: AbortSignal) {
  const { today, context, message, recent, currency } = input
  const words = new Set(terms(message + ' ' + (recent.at(-1)?.user ?? '')).filter(w => w.length >= 4))
  const known = context.facts.map(({ about, key, kind, text }, i) =>
    ({ id: String(i + 1), about, key: kind === 'payment' ? '' : key, kind, text }))
    .filter(f => terms(f.text).some(w => words.has(w)) || terms(f.about).some(w => quoted(message, w))).slice(0, 3)
  const pages = context.pages.map(p => p.address)
  const data = { today, currency, pages, known, recent: recent.slice(-2).map(t => t.user), message }
  const raw = await ai.complete('memory', instruction + JSON.stringify(data), schema(pages), signal)
  return parseNotes(JSON.parse(raw), input)
}
