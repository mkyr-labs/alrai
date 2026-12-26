import type { Context, Memory, Observation } from '@alrai/memory'

// The model sees only the status of recalled lines. No model call can write a Map page.
export function mapStatus(memory: Memory, context: Context) {
  const pending = new Set(memory.suggestions().map(s => s.fact))
  const saved = new Set<string>()
  const waiting = new Set<string>()
  for (const f of context.facts) {
    if (pending.has(f.id)) waiting.add(f.id)
    else if (context.pages.some(p => p.address === f.about && p.text.includes(f.text))) saved.add(f.id)
  }
  return { latest: 'not saved', saved: [...saved], waitingForYourOK: [...waiting] }
}

// Check before the preview, transcript and extraction. An earlier approval is
// never evidence that a new request has been carried out.
const claim = /\b(?:saved|recorded|logged|stored|filed|registered|updated|changed|added|written|removed|deleted|scheduled|booked|approved|marked|remembered|noted|made (?:the|that) change|on file|already in (?:your|the) (?:map|records)|i(?:'ve| have| just| will|’ll|'ll| can)? (?:save|record|log|store|update|change|add|remember|keep|note|make sure))\b|^(?:done|all set)\b/i
const internal = /skipped (?:a|an invalid) correction|please restate the current value|waiting for (?:review|approval|your ok)|still says|pending correction/i

export function checkedReply(raw: string, message: string, currency: string, explicit: Observation[]) {
  const events = explicit.filter(f => f.kind === 'event')
  if (events.length && events.length === explicit.length) return events.map(f => {
    const text = f.text.replace(/^I /, 'You ').replace(/^(Bought|Paid|Spent|Purchased|Earned)\b/, verb => 'You ' + verb.toLowerCase())
      .replace(/\bme\b/gi, 'you').replace(/\bmy\b/gi, 'your')
    return text
  }).join('\n')
  const parts = raw.replace(/\b(?:logged|recorded) but not (?:counted|treated) as\b/gi, 'not counted as')
    .replace(/,\s+which (?:is|was) scheduled\b[^.?!]*/gi, '')
    .split(/(?<=[.!?])\s+|\n+/)
  const clean = parts.filter(s => !claim.test(s) && !internal.test(s) &&
    !/\b(?:now|already|definitely|it is|it's|that's) (?:in|on) (?:the |your )?(?:map|file|records?|books|ledger|income)\b/i.test(s))
    .map(s => s.replace(/,?\s+(?:for a total of|adding up to)\b.+/i, '.'))
    .join(' ').trim()
  if (!clean) return claim.test(raw) ? 'I haven’t changed your Map.' : 'Understood.'
  // An unqualified amount is not a US dollar amount.
  return clean.replace(/[£€$](?=\s*\d)/g, sign => message.includes(sign) ? sign : currency)
}
