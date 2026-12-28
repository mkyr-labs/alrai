import { id, localDay, now, terms } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { currencyFor, financeNotice, Memory, period, possibleTotal, quoted, type Context, type Notes, type Query, type Turn } from '@alrai/memory'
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
  const contacts = [...new Set(facts.flatMap(f => f.person ? [f.person] : []))]
  const candidates = contacts.filter(name => name.split(' ').some(w => w.length >= 4 && quoted(question, w)))
  const contact = contacts.find(name => quoted(question, name)) ?? (candidates.length === 1 ? candidates[0] : undefined)
  const shortName = requested && terms(requested).find(w => w.length >= 4 && quoted(question, w))
  query.subject = query.scope === 'party' && contact ? contact :
    requested && quoted(question, requested) ? requested : shortName || contact || (referenced ? requested : '')
  if (payments && query.scope === 'party' && !query.subject) return 'Which person or company do you mean?'
  const range = period(question, at, payments)
  const phrase = payments && query.period
  const verified = phrase && quoted(question, phrase) ? period(phrase, at, true) : undefined
  // A normalized model label (e.g. "Q1 2027") may not be a verbatim
  // substring. A complete period in the member's question is sufficient.
  if (payments && (range?.from === '' || !range && phrase && !verified?.from)) return 'Which dates should I use?'
  Object.assign(query, range ?? verified)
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
  const input = { at, today, context, recent, message, currency, pending, knownCurrencies }
  const signal = options?.signal
  const prompt = { today, currency, context: forChat(context), recent: recent.slice(-3), message }
  const turnId = id('t')
  const { draft, ran } = await reply(ai, prompt, name, turnId, signal, privateInput ? undefined : options?.tools)
  const privateTurn = privateInput || sensitive(draft)
  // Only lookup markers need the second call before there's a reply.
  // For a suspected sum, give the Finance answer immediately. A verified
  // payment lookup can then add the individual receipts, never a draft sum.
  const marker = draft.trim()
  const lookup = marker === '[INCOME]' || marker === '[EXPENSE]'
  const unverified = !ran && possibleTotal(message, draft, context.facts, at)
  const deferred = !privateTurn && (lookup || marker === '[STATUS]')
  // Ranked chat context can omit older receipts for the same topic.
  // Let the classifier select IDs from the full period, not just top hits.
  if (lookup) {
    const range = period(message, at, true)
    const known = new Set(context.facts.map(f => f.id))
    for (const f of memory.evidence(memory.mapPages())) {
      if (known.has(f.id) || f.validFrom > at || f.kind !== 'payment' || f.validUntil) continue
      const day = localDay(f.validFrom)
      if (range?.from && day < range.from || range?.until && day > range.until) continue
      context.facts.push(f)
    }
  }
  let answer = privateTurn ? 'Please keep passwords, keys and card numbers private.' :
    lookup || unverified ? financeNotice : marker === '[STATUS]' ? 'I couldn’t verify that.' : safeReply(draft)
  signal?.throwIfAborted()
  if (!deferred) options?.onReply?.(answer)

  let notes: Notes
  let warning: string | undefined
  try {
    notes = await extract(ai, input, signal)
  } catch {
    notes = { facts: [], summary: '' }
    if (!signal?.aborted) warning = 'I couldn’t check this message. Could you repeat the details you want me to remember?'
  }
  // Keep the member's new facts, but don't replace a plugin answer with a memory lookup.
  if (ran) delete notes.query
  const query = notes.query
  if (query && lookup) query.operation = marker === '[INCOME]' ? 'income' : 'expense'
  if (query?.operation === 'status' || marker === '[STATUS]') {
    // The extraction classifier sometimes mistakes a business status
    // question for an approval check. Keep an actual answer intact.
    if (marker === '[STATUS]') answer = notes.facts.length || notes.paymentIssue || notes.missingFact
      ? 'Understood.' : approval(memory, context.facts, message, query?.subject)
    delete notes.query
  } else if (query) {
    if (query.operation === 'income' || query.operation === 'expense') answer = financeNotice
    const clarification = prepareQuery(query, context.facts, recent, at)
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
  if (deferred) options?.onReply?.(turn.answer)
  return { ...turn, answer: turn.notice ? turn.answer + '\n' + turn.notice : turn.answer, warning }
}
