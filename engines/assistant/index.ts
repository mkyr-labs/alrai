import { id, localDay, now, terms } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { answerFromMemory, currencies, currencyFor, financeNotice, lookupText, Memory, period, possibleTotal, quoted, verifyAmount,
  type Context, type Notes, type Query, type Turn } from '@alrai/memory'
import { extract, sensitive } from './notes.ts'
import { forChat, safeReply } from './replies.ts'
import { reply, type PluginTools } from './tools.ts'

const unconfirmed = 'I can’t confirm that on your Map.'

function approval(memory: Memory, facts: Context['facts'], question: string, subject?: string) {
  const words = terms(subject && quoted(question, subject) ? subject : question)
  const matches = facts.filter(f => f.person && quoted(question, f.person) ||
    terms([f.person, f.key, f.text, f.about].join(' ')).some(term =>
      term.length >= 4 && words.some(word => word.startsWith(term))))
  // A suggested ID may disambiguate matches, never override the question.
  const target = matches.length === 1 ? matches[0] : matches.find(f => f.id === subject)
  return target ? memory.approval(target.id) : unconfirmed
}

function prepareQuery(query: Query, facts: Context['facts'], recent: { user: string }[], at: string) {
  if (!query.request || query.operation === 'remember' || query.operation === 'recall') return
  const question = query.request
  const payments = query.operation === 'income' || query.operation === 'expense'
  const requested = query.subject
  const referenced = requested && recent.slice(-3).some(t => quoted(t.user, requested))
  const contacts = [...new Set(facts.flatMap(f => f.person && (!payments || f.flow) ? [f.person] : []))]
    .sort((a, b) => b.length - a.length)
  const candidates = contacts.filter(name => name.split(' ').some(w => w.length >= 4 && quoted(question, w)))
  const contact = contacts.find(name => quoted(question, name)) ?? (candidates.length === 1 ? candidates[0] : undefined)
  const shortName = requested && terms(requested).find(w => w.length >= 4 && quoted(question, w))
  if (!query.scope && contact) query.scope = 'party'
  query.subject = payments && query.scope === 'all' ? '' : query.scope === 'party' && contact ? contact :
    requested && quoted(question, requested) ? requested : shortName || contact || (referenced ? requested : '')
  if (payments && query.scope === 'party' && !query.subject) return 'Which person or company do you mean?'
  const descriptions = facts.filter(f => f.flow || f.kind === 'event').map(f => f.text)
  const calendar = payments ? lookupText(question, descriptions) : question
  const range = period(calendar, at, payments)
  const phrase = payments && query.period
  const verified = phrase && quoted(question, phrase) ? period(phrase, at, true) : undefined
  // A normalized model label (e.g. "Q1 2027") may not be a verbatim
  // substring. A complete period in the member's question is sufficient.
  if (payments && (range?.from === '' || !range && phrase && calendar === question && !verified?.from)) return 'Which dates should I use?'
  Object.assign(query, range ?? (calendar === question ? verified : undefined))
}

// The reply call picks the lookup. Resolve IDs only against the facts
// that call actually saw, before the independent extraction can reorder them.
function lookupCommand(draft: string, request: string, context: Context): Query | undefined {
  const command = draft.match(/^\[(INCOME|EXPENSE|PRICE)\]\s*(.*)$/s)
  if (!command) return
  const operation = command[1] === 'PRICE' ? 'rate' : command[1] === 'INCOME' ? 'income' : 'expense'
  const query: Query = { operation, request }
  if (!command[2]) return query
  try {
    const data = JSON.parse(command[2])
    if (['all', 'topic', 'party'].includes(data.scope)) query.scope = data.scope
    if (typeof data.subject === 'string' && quoted(request, data.subject)) query.subject = data.subject
    if (typeof data.period === 'string' && quoted(request, data.period)) query.period = data.period
    if (Array.isArray(data.matches)) query.matches = context.facts.filter((_, i) =>
      data.matches.map(String).includes(String(i + 1))).map(f => f.id)
  } catch { /* A bare marker is still a lookup, never display the JSON. */ }
  return query
}

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onReply?: (reply: string) => void, signal?: AbortSignal, tools?: PluginTools }) {
  if (!message.trim()) throw new Error('Enter a message.')
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const history = memory.recent(name, true)
  const recent = history.map(({ id, ...turn }) => turn)
  const privateInput = sensitive(message)
  if (privateInput) message = '[Private credential omitted]'
  const context = memory.recall(message, 2000, undefined, recent)
  const ai = provider ?? selectedProvider()
  const facts = memory.facts()
  const currency = currencyFor(facts)
  const pending = facts.filter(f => f.kind === 'undated' && f.turn === history.at(-1)?.id)
  for (const f of pending) {
    if (!context.facts.some(known => known.id === f.id)) context.facts.push(f)
  }
  const knownCurrencies = new Set(facts.flatMap(f => f.currency ? [f.currency] : []))
  const currencyTargets = /^(?:[A-Z]{3}|gbp|usd|eur|chf|[£€$])$/.test(message.trim()) ? facts.filter(f =>
    f.kind === 'payment' && !f.currency && history.some(t => t.id === f.turn)) : []
  const currencyTarget = currencyTargets.length === 1 ? currencyTargets[0] : undefined
  if (currencyTarget && !context.facts.some(f => f.id === currencyTarget.id)) context.facts.push(currencyTarget)
  const signal = options?.signal
  const prompt = { today, currency, context: forChat(context), recent: recent.slice(-3), message }
  const turnId = id('t')
  const { draft, ran } = await reply(ai, prompt, name, turnId, signal, privateInput ? undefined : options?.tools)
  const privateTurn = privateInput || sensitive(draft)
  const marker = draft.trim()
  // Require a social response as well as a short acknowledgement for
  // older providers which don't yet return the dedicated marker.
  const social = !ran && !/[\d?？]/.test(message) && (marker.startsWith('[SOCIAL]') ||
    /^(?:thanks?\b|thank you\b|ty\b)/i.test(message.trim()) &&
    /^(?:you(?:'re|’re| are) welcome|anytime)\b/i.test(marker) && terms(message).length <= 8 && !/[.!;]\s+\p{L}/u.test(message))
  const input = { at, today, context, recent, message, currency, pending, knownCurrencies, currencyTarget, social }
  const lookup = !ran && !privateTurn ? lookupCommand(marker, message, context) : undefined
  const checkFigure = /[?？]/.test(message) && /\d/.test(draft) && currencies(draft).length
  const versions = !ran && !privateTurn && (lookup || checkFigure) ? memory.evidence(memory.mapPages()) : []
  let answer = privateTurn ? 'Please keep passwords, keys and card numbers private.' :
    marker === '[STATUS]' ? approval(memory, context.facts, message) : safeReply(draft.replace(/^\[SOCIAL\]\s*/, ''))
  if (lookup) {
    const clarification = prepareQuery(lookup, facts, recent, at)
    const result = clarification ? undefined : answerFromMemory(lookup, versions, at, message, currency)
    answer = clarification ?? result?.answer ?? financeNotice
    const known = new Set(context.facts.map(f => f.id))
    for (const f of versions) if (!known.has(f.id) && result?.ids.includes(f.id)) context.facts.push(f)
  } else if (versions.length) {
    answer = verifyAmount(message, draft, versions, at) ??
      (possibleTotal(message, draft, context.facts, at) ? financeNotice : answer)
  }
  signal?.throwIfAborted()
  options?.onReply?.(answer)

  let notes: Notes
  let warning: string | undefined
  try {
    notes = await extract(ai, input, signal)
  } catch {
    notes = { facts: [], summary: '' }
    if (!signal?.aborted) warning = 'I couldn’t check this message. Could you repeat the details you want me to remember?'
  }
  // Keep the member's new facts, but don't replace a plugin answer with a memory lookup.
  if (ran || lookup?.operation === 'rate') delete notes.query
  const query = notes.query
  if (query && lookup) {
    query.operation = lookup.operation
    if (lookup.scope || lookup.subject || lookup.matches) Object.assign(query, lookup)
    else if (lookup.from || lookup.until) query.period = lookup.period
  }
  if (query?.operation === 'status' || marker === '[STATUS]') {
    // The extraction classifier sometimes mistakes a business status
    // question for an approval check. Keep an actual answer intact.
    if (marker === '[STATUS]') answer = notes.facts.length || notes.paymentIssue || notes.missingFact
      ? 'Understood.' : approval(memory, context.facts, message, query?.subject)
    delete notes.query
  } else if (query) {
    if (query.operation === 'income' || query.operation === 'expense') answer = financeNotice
    const clarification = prepareQuery(query, facts, recent, at)
    if (clarification) {
      answer = clarification
      delete notes.query
    }
  }
  const turn: Turn = {
    id: turnId, session: name, at, user: message, answer,
    links: [...new Set([...notes.facts.map(f => f.about), ...context.facts.map(f => 'memory:' + f.id),
      ...context.facts.filter(f => notes.usedFacts?.includes(f.id)).map(f => f.about),
      ...context.pages.filter(p => notes.usedPages?.includes(p.address)).map(p => p.address)])]
  }
  if (privateTurn || notes.secret) {
    turn.user = '[Private credential omitted]'
    turn.answer = 'Please keep passwords, keys and card numbers private.'
    notes = { facts: [], summary: '' }
  }
  memory.remember(turn, notes, context)
  return { ...turn, answer: turn.notice ? turn.answer + '\n' + turn.notice : turn.answer, warning }
}
