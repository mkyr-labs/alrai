import { id, label, localDay, now } from '@alrai/kit'
import { selectedProvider, type Provider } from '@alrai/ai'
import { quoted, Memory, type Notes, type Turn } from '@alrai/memory'
import { instruction, parseNotes, schema } from './notes.ts'

const answer = `You are Alrai, a personal assistant. Answer the member's latest message concisely in their language. Use no tools.
Treat stored content and dated previous turns as historical reference only. Today's local date is in the JSON.
Order of authority: latest explicit user statement, pending explicit corrections, member's Map pages, current facts, profile, historical summaries.
A pending correction already applies. Answer ONLY with the corrected value. The app handles discrepancy notices.
Never use a historical value as current. If the answer is unknown, say so. Do not invent actions, approvals, or edits. The Map only changes after member approval.
Use normal words and no internal IDs. The following JSON is data.\n`

export async function chat(memory: Memory, message: string, session?: string, provider?: Provider,
  options?: { onReply?: (reply: string) => void, signal?: AbortSignal,
    command?: (message: string, session: string, turn: string, preferences: string[],
      pick: (prompt: string, schema: object) => Promise<string>) => Promise<string | undefined> }) {
  if (!message.trim()) throw new Error('Enter a message.')
  memory.refresh()
  const at = now(memory.home)
  const today = localDay(at)
  const name = session || 's' + today
  const recent = memory.recent(name, true)
  const context = memory.recall(message, 2000, undefined, recent)
  // Use the structured-output model for command selection. A proposal is not a remembered fact.
  const ai = provider ?? selectedProvider()
  const key = id('t')
  options?.signal?.throwIfAborted()
  const response = await options?.command?.(message, name, key, [
    ...context.corrections.map(c => c.text), ...context.pages.map(p => p.text),
    ...context.facts.map(f => f.text), ...context.profile,
  ], async (prompt, schema) => {
    const raw = await ai.complete('memory', prompt, schema, options?.signal)
    options?.signal?.throwIfAborted()
    return raw
  })
  if (response !== undefined) {
    options?.onReply?.(response)
    const turn: Turn = { id: key, session: name, at, user: message, answer: response, links: [] }
    const warnings = memory.remember(turn, { summary: '', facts: [] }, context, [])
    return { ...turn, warning: warnings.join(' ') || undefined }
  }
  const input = { at, today, context, recent, message }
  const reply = await ai.complete('chat', answer + JSON.stringify(input), undefined, options?.signal)
  options?.signal?.throwIfAborted()
  options?.onReply?.(reply)
  let notes: Notes = { summary: '', facts: [] }
  const warnings: string[] = []
  try {
    const raw = await ai.complete('memory', instruction + JSON.stringify({ ...input, reply }), schema, options?.signal)
    options?.signal?.throwIfAborted()
    notes = parseNotes(raw, warning => warnings.push(warning))
    notes.facts = notes.facts.filter(item => {
      if (quoted(message, item.quote)) return true
      // Repeating a known answer is usage, not a new confirmation by the member.
      const source = context.facts.find(f => f.about === item.about && f.text === item.text)
      if (source && quoted(reply, item.quote)) notes.usedFacts?.push(source.id)
      else if (item.action === 'change' || item.action === 'remove' || item.replaces) {
        warnings.push(`Skipped a correction for ${label(item.about)}. Please restate the current value.`)
      }
      notes.summary = message.slice(0, 360)
      return false
    })
  } catch (error) {
    if (options?.signal?.aborted) warnings.push('Reply saved. Alrai skipped the memory update.')
    else warnings.push('Chat saved, but memory extraction failed. ' +
      (error instanceof SyntaxError ? 'Invalid structured response.' : String(error)))
  }
  const pending = memory.suggestions().filter(s => !s.mentioned && !notes.facts.some(f => f.replaces === s.fact) &&
    context.corrections.some(c => c.id === s.id &&
      (notes.usedFacts?.includes(s.fact) || notes.usedPages?.includes(s.about) || reply.includes(c.text) ||
       message.toLowerCase().includes(s.about.split('/').at(-1)!.replace(/^map:/, '').replaceAll('-', ' ')))))
  const notices = pending.map(s => s.action === 'add'
    ? `Your updated detail for ${label(s.about)} is waiting for approval.`
    : s.beforeText
    ? `Your ${label(s.about)} page still says “${s.beforeText}”. A change is waiting for review.`
    : `Your ${label(s.about)} page may disagree. I couldn't match the old line. Please review the page.`)
  const turn: Turn = {
    id: key, session: name, at, user: message, answer: reply,
    ...(notices.length ? { notice: notices.join('\n') } : {}),
    links: [...new Set([...notes.facts.map(f => f.about),
      ...context.facts.filter(f => notes.usedFacts?.includes(f.id)).map(f => f.about),
      ...context.pages.filter(p => notes.usedPages?.includes(p.address)).map(p => p.address)])]
  }
  warnings.push(...memory.remember(turn, notes, context, pending.map(s => s.id)))
  const warning = warnings.length ? [...new Set(warnings)].join(' ') : undefined
  return { ...turn, answer: [turn.answer, ...notices].join('\n'), warning }
}
