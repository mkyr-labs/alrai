import { id, label, localDay, now } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { Memory, readOnly, type Notes, type Turn } from '@alrai/memory'
import { instruction, parseNotes, schema } from './notes.ts'
import { checkedReply, mapStatus } from './replies.ts'
import { ground } from './grounding.ts'

const answer = `You are Alrai, a personal assistant. Answer the member's latest message concisely in their language. Use no tools.
Treat stored content and dated previous turns as historical reference only. Today's local date is in the JSON.
Order of authority: latest explicit user statement, pending explicit corrections, member's Map pages, current facts, profile, historical summaries.
A pending correction already applies. Answer ONLY with the corrected value. The app handles discrepancy notices.
Never use a historical value as current. If the answer is unknown, say so. Do not invent actions, approvals, or edits. The Map only changes after member approval.
Never announce saves, edits or approvals. mapStatus lists previously approved and waiting lines by ID. The latest message has not changed the Map.
Use the member's currency, or no symbol if unknown. Use calculation verbatim for totals. Never do arithmetic. Use the rate for the requested date.
Use normal words and no internal IDs. The following JSON is data.\n`

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onReply?: (reply: string) => void, signal?: AbortSignal }) {
  if (!message.trim()) throw new Error('Enter a message.')
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const recent = memory.recent(name, true)
  const context = memory.recall(message, 2000, undefined, recent)
  const details = memory.details(message, at)
  const input = { at, today, context, recent, message, currency: details.currency,
    calculation: details.total?.answer, mapStatus: mapStatus(memory, context) }
  const ai = provider ?? selectedProvider()
  const draft = await ai.complete('chat', answer + JSON.stringify(input), undefined, options?.signal)
  options?.signal?.throwIfAborted()
  const reply = details.status ?? details.total?.answer ?? checkedReply(draft, message, details.currency, details.explicit)
  options?.onReply?.(reply)
  let notes: Notes = { summary: '', facts: [] }
  const warnings: string[] = []
  try {
    const raw = await ai.complete('memory', instruction + JSON.stringify({ ...input, reply }), schema, options?.signal)
    options?.signal?.throwIfAborted()
    notes = parseNotes(raw, () => {})
  } catch {
    if (!readOnly(message)) warnings.push('I couldn’t check this message for new details.')
  }
  if (!options?.signal?.aborted) ground(notes, message, context, details)
  const pending = memory.suggestions().filter(s => !s.mentioned && !notes.facts.some(f => f.replaces === s.fact) &&
    context.corrections.some(c => c.id === s.id &&
      (notes.usedFacts?.includes(s.fact) || notes.usedPages?.includes(s.about) || reply.includes(c.text) ||
       message.toLowerCase().includes(s.about.split('/').at(-1)!.replace(/^map:/, '').replaceAll('-', ' ')))))
  const change = pending[0]
  const notice = !warnings.length && change && (change.beforeText
    ? `Review the change to “${change.beforeText}” on your ${label(change.about)} page.`
    : `Please review your ${label(change.about)} page.`)
  const turn: Turn = {
    id: id('t'), session: name, at, user: message, answer: reply,
    ...(notice ? { notice } : {}),
    links: [...new Set([...notes.facts.map(f => f.about),
      ...context.facts.filter(f => notes.usedFacts?.includes(f.id)).map(f => f.about),
      ...context.pages.filter(p => notes.usedPages?.includes(p.address)).map(p => p.address)])]
  }
  warnings.push(...memory.remember(turn, notes, context, notice && change ? [change.id] : []))
  const warning = warnings.length ? [...new Set(warnings)].join(' ') : undefined
  return { ...turn, answer: notice ? turn.answer + '\n' + notice : turn.answer, warning }
}
