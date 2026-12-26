import { id, localDay, now } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { calculation, currencyFor, Memory, requestedPeriod, type Notes, type Turn } from '@alrai/memory'
import { extract } from './notes.ts'
import { answer } from './replies.ts'

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onReply?: (reply: string) => void, signal?: AbortSignal }) {
  if (!message.trim()) throw new Error('Enter a message.')
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const recent = memory.recent(name, true)
  let context = memory.recall(message, 2000, undefined, recent)
  const ai = provider ?? selectedProvider()
  const currency = currencyFor(memory.facts())
  const input = { at, today, context, recent, message, currency }
  const signal = options?.signal
  let notes: Notes
  let warning: string | undefined
  try {
    notes = await extract(ai, input, signal)
  } catch {
    signal?.throwIfAborted()
    notes = { facts: [], summary: '' }
    warning = 'I couldn’t check this message for new details.'
  }
  signal?.throwIfAborted()
  const query = notes.query
  const valid = query && query.operation !== 'remember' && requestedPeriod(query, message, at)
  if (valid && query?.from) context = memory.recall(message, 2000, undefined, recent, query.from)
  const result = valid && calculation(query, memory.evidence(memory.mapPages()), at, message, currency)
  if (result) notes.usedFacts = result.ids
  const reply = result ? result.answer : !valid && (query?.operation === 'income' || query?.operation === 'expense')
    ? 'Which dates should I total?' : await answer(ai, { ...input, context }, notes, signal)
  signal?.throwIfAborted()
  const turn: Turn = {
    id: id('t'), session: name, at, user: message, answer: reply,
    links: [...new Set([...notes.facts.map(f => f.about),
      ...context.facts.filter(f => notes.usedFacts?.includes(f.id)).map(f => f.about),
      ...context.pages.filter(p => notes.usedPages?.includes(p.address)).map(p => p.address)])]
  }
  memory.remember(turn, notes, context)
  options?.onReply?.(turn.answer)
  return { ...turn, answer: turn.notice ? turn.answer + '\n' + turn.notice : turn.answer, warning }
}
