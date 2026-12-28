import { currencies, display, needsDirection, numbers, quoted, type Context, type Observation, type Query } from '@alrai/memory'
import type { PluginTools } from './tools.ts'
import { sensitive } from './notes.ts'

export function isPayment(f: Pick<Context['facts'][number], 'kind' | 'flow' | 'person' | 'amount'>) {
  return !!f.flow || f.kind === 'payment' || f.kind === 'undated' || needsDirection(f)
}

export function paymentQuestion(query?: Query) {
  return query?.operation === 'income' || query?.operation === 'expense'
}

export const currencyQuestion = 'Which currency should I use?'
export const missingClient = 'This client isn’t in Deals yet, so I couldn’t add the deal.'
export function sentForReview(count: number) {
  return 'I sent ' + (count === 1 ? '1 change' : count + ' changes') + ' to Needs your OK for review.'
}

// If the first call only acknowledged a statement, the independent classifier
// may still have verified one new transfer. Never turn a correction or repeat
// into an addition, or bypass a plugin's approval requirement.
export async function proposeMissed(tools: PluginTools, fact: Observation, usual: string, session: string, turn: string) {
  if (!fact.amount || fact.action !== 'add' || fact.replaces || fact.intent && !['new', 'partial'].includes(fact.intent)) return
  const debt = fact.kind === 'unpaid'
  if (debt ? !fact.person || !quoted(fact.quote, fact.person) : fact.kind !== 'payment' || !fact.flow || !fact.validFrom) return
  const plugin = debt ? 'deals' : 'money'
  if (!tools.catalog.some(t => t.plugin === plugin && t.command === 'add' && t.requiresApproval)) return
  const currency = fact.currency || (debt ? usual : '')
  if (!currency) return currencyQuestion
  const returned = fact.amount.startsWith('-')
  const amount = display(fact.amount.replace(/^-/, '')).replaceAll(',', '')
  const args = debt ? { client: fact.person, title: fact.text, value: amount, currency } : {
    amount, currency, direction: returned || fact.flow === 'expense' ? 'out' : 'in', day: fact.validFrom,
    ...(fact.person && { party: fact.person }), ...(returned || fact.flow === 'refund' ? { kind: 'refund' } : {})
  }
  try {
    const result = await tools.call(plugin, 'add', args, session, turn)
    if ('pending' in result) return sentForReview(1)
  } catch (error) {
    if (debt && error instanceof Error && error.message.startsWith('Client not found.')) return missingClient
  }
  return 'I couldn’t send that change for review.'
}

export const unchecked = 'I couldn’t verify that in Money.'

// The model can word a Money answer, but cannot supply new figures. Only
// display fields count as evidence, never IDs, versions, notes or minor units.
export function checkedReply(draft: string, rows: Record<string, string>[], dates: string[], count = rows.length) {
  const days = new Set(numbers([...dates, ...rows.map(r => r.day)].join(' ')).map(n => n.amount))
  const values = rows.flatMap(row => numbers([row.income, row.spending, row.net, row.amount].join(' '))
    .map(n => ({ amount: n.amount, currency: row.currency })))
  // Compare a normalized copy, preserving the member's language and formatting.
  const text = draft.replace(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g, '$3-$2-$1')
    .replace(/(?<=\d)[ \u00a0\u202f](?=\d{3}(?:[.,]\d+)?\b)/g, '')
  for (const { index, raw, amount } of numbers(text)) {
    const before = text.slice(0, index)
    const after = text.slice(index + raw.length)
    const prefix = before.match(/(?:\p{Sc}|\b[A-Z]{3})[ \t]*$/u)?.[0] ?? ''
    const suffix = after.match(/^[ \t]*(?:\p{Sc}|[A-Z]{3}\b)/u)?.[0] ?? ''
    const code = currencies(prefix + raw + suffix)[0]
    if (!code && days.has(amount)) continue
    const ordinal = /(?:^|\n)\s*$/.test(before) && /^[.)]\s/.test(after)
    if (!code && /^\d+$/.test(raw) && Number(raw) <= count && (ordinal || isCount(after))) continue
    if (!amount || !values.some(v => v.amount === amount && (!code || code === v.currency))) return unchecked
  }
  return draft
}

export function isCount(after: string) {
  return /^\s+(?:payments?|entries|transactions?|times?|receipts?|zahlungen|paiements?)\b/i.test(after)
}

// Older providers can still request a memory lookup. Resolve it from the
// same plugin, without asking the model to add or reconstruct anything.
export async function moneyLookup(tools: PluginTools, query: Query, session: string, turn: string) {
  const total = query.total ?? /\b(?:how much|total|sum)\b/i.test(query.request ?? '')
  const command = total ? 'totals' : 'list'
  if (!tools.catalog.some(t => t.plugin === 'money' && t.command === command && !t.requiresApproval)) return unchecked
  const by = query.scope === 'party' ? 'party' : query.scope === 'topic' ? 'category' : undefined
  if (by && !query.subject) return unchecked
  const args = { ...(query.from && { from: query.from }), ...(query.until && { to: query.until }), ...(total && by && { by }) }
  try {
    const output = await tools.call('money', command, args, session, turn)
    if (!('result' in output) || !Array.isArray(output.result)) return unchecked
    const lines: string[] = []
    for (const row of output.result) {
      if (by && row[by]?.toLowerCase() !== query.subject?.toLowerCase()) continue
      if (total) {
        const income = query.operation === 'income'
        lines.push((income ? 'Income: ' + row.income : 'Spending: ' + row.spending) + ' ' + row.currency)
      } else {
        const direction = query.operation === 'income' ? 'in' : 'out'
        if (row.status !== 'done' || row.kind === 'transfer' || row.direction !== direction) continue
        lines.push([row.day, row.party, row.kind, row.amount + ' ' + row.currency].filter(Boolean).join(' · '))
      }
    }
    const text = lines.join('\n')
    return sensitive(text) || text.length > 16000 ? unchecked : text || 'No matching payments in Money.'
  } catch { return unchecked }
}
