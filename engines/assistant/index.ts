import { id, localDay, now, terms } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { calculation, currencyFor, Memory, period, quoted, type Notes, type Turn } from '@alrai/memory'
import { extract, sensitive } from './notes.ts'
import { forChat, instruction, safeReply } from './replies.ts'

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onReply?: (reply: string) => void, signal?: AbortSignal }) {
  if (!message.trim()) throw new Error('Enter a message.')
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const recent = memory.recent(name, true)
  const privateInput = sensitive(message)
  if (privateInput) message = '[Private credential omitted]'
  const range = period(message, at)
  const context = memory.recall(message, 2000, undefined, recent, range?.until)
  const ai = provider ?? selectedProvider()
  const currency = currencyFor(memory.facts())
  const input = { at, today, context, recent, message, currency }
  const signal = options?.signal
  const evidence = memory.evidence(memory.mapPages())
  const contact = context.facts.find(f => f.person && (quoted(message, f.person) ||
    f.person.split(' ').some(w => w.length >= 4 && quoted(message, w))))?.person
  const payments = context.facts.filter(f => f.kind === 'payment')
  const candidates = payments.filter(f => contact ? f.person === contact :
    terms(message).some(w => w.length >= 4 && quoted(f.text, w)))
  const payment = candidates.length === 1 ? candidates[0] : undefined
  const status = payment && memory.approval(payment.id)
  const totals = (['income', 'expense'] as const).flatMap(operation => {
    const result = calculation({ operation, ...range, subject: contact ?? '' }, evidence, at, message, currency)
    return result ? [{ operation, ...result }] : []
  })
  const prompt = { today, currency, context: forChat(context), recent: recent.slice(-3), status: payment && { text: payment.text, status },
    totals: totals.filter(t => t.ids.length).map(t => ({ operation: t.operation, total: t.answer.split('\n')[0] })), message }
  const draft = await ai.complete('chat', instruction + JSON.stringify(prompt), undefined, signal)
  const privateTurn = privateInput || sensitive(draft)
  const reply = privateTurn ? 'Please keep passwords, keys and card numbers private.' :
    draft.trim() === '[STATUS]' ? status ?? 'I can’t confirm that on your Map.' :
    safeReply(draft, status)
  signal?.throwIfAborted()
  options?.onReply?.(reply)

  let notes: Notes
  let warning: string | undefined
  try {
    notes = await extract(ai, input, signal)
  } catch {
    notes = { facts: [], summary: '' }
    if (!signal?.aborted) warning = 'I couldn’t check this message for new details.'
  }
  const query = notes.query
  const requested = query?.subject
  const referenced = requested && (quoted(message, requested) ||
    recent.slice(-3).some(t => quoted(t.user, requested)))
  const subject = referenced ? requested : contact ?? ''
  const result = query && query.operation !== 'remember' && range?.from !== '' &&
    calculation({ ...query, ...range, subject }, evidence, at, message, currency)
  let answer = result ? result.answer : reply
  if (query?.operation === 'status') {
    const matches = subject ? payments.filter(f => quoted(f.person ?? '', subject) || quoted(f.text, subject)) : candidates
    const target = matches.length === 1 ? matches[0] : !subject && payments.length === 1 ? payments[0] : undefined
    answer = target ? memory.approval(target.id) : 'I can’t confirm that on your Map.'
  }
  if (result) notes.usedFacts = result.ids
  const turn: Turn = {
    id: id('t'), session: name, at, user: message, answer,
    links: [...new Set([...notes.facts.map(f => f.about), ...context.facts.map(f => 'memory:' + f.id),
      ...totals.flatMap(t => t.ids.map(ref => 'memory:' + ref)),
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
