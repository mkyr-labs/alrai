import { id, localDay, now, terms } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { currencyFor, Memory, period, quoted, type Context, type Notes, type Query, type Turn } from '@alrai/memory'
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
  const total = query.operation === 'income' || query.operation === 'expense'
  const requested = query.subject
  const referenced = requested && (quoted(question, requested) ||
    recent.slice(-3).some(t => quoted(t.user, requested)))
  const contact = facts.find(f => f.person && (quoted(question, f.person) ||
    f.person.split(' ').some(w => w.length >= 4 && quoted(question, w))))?.person
  query.subject = referenced ? requested : contact ?? ''
  if (total && query.scope === 'party' && !query.subject) return 'Which person or company do you mean?'
  const range = period(question, at, total)
  const phrase = total && query.period
  const verified = phrase && quoted(question, phrase) ? period(phrase, at, true) : undefined
  if (total && (range?.from === '' || phrase && !verified?.from)) return 'Which dates should I use?'
  Object.assign(query, range ?? verified)
}

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onReply?: (reply: string) => void, signal?: AbortSignal, tools?: PluginTools }) {
  if (!message.trim()) throw new Error('Enter a message.')
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const recent = memory.recent(name, true)
  const privateInput = sensitive(message)
  if (privateInput) message = '[Private credential omitted]'
  const context = memory.recall(message, 2000, undefined, recent)
  const ai = provider ?? selectedProvider()
  const currency = currencyFor(memory.facts())
  const input = { at, today, context, recent, message, currency }
  const signal = options?.signal
  const prompt = { today, currency, context: forChat(context), recent: recent.slice(-3), message }
  const turnId = id('t')
  const draft = await reply(ai, prompt, name, turnId, signal, privateInput ? undefined : options?.tools)
  const privateTurn = privateInput || sensitive(draft)
  // A total or approval needs the second call's scope and any new
  // transfers. Never preview an unfiltered or pre-update figure.
  const marker = draft.trim()
  const deferred = !privateTurn && ['[STATUS]', '[INCOME]', '[EXPENSE]'].includes(marker)
  let answer = privateTurn ? 'Please keep passwords, keys and card numbers private.' :
    deferred ? 'I couldn’t verify that.' : safeReply(draft)
  signal?.throwIfAborted()
  if (!deferred) options?.onReply?.(answer)

  let notes: Notes
  let warning: string | undefined
  try {
    notes = await extract(ai, input, signal)
  } catch {
    notes = { facts: [], summary: '' }
    if (!signal?.aborted) warning = 'I couldn’t check this message for new details.'
  }
  const query = notes.query
  if (query?.operation === 'status' || marker === '[STATUS]') {
    answer = approval(memory, context.facts, message, query?.subject)
    delete notes.query
  } else if (query) {
    if ((marker === '[INCOME]' || marker === '[EXPENSE]') &&
        (query.operation === 'remember' || query.operation === 'recall')) {
      query.operation = marker === '[INCOME]' ? 'income' : 'expense'
    }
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
