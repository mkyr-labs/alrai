import { localDay } from '@alrai/kit'
import { currencies, display, minor, needsDirection, numbers, quoted, type Context, type Observation, type Query } from '@alrai/memory'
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

// Money exposes the preview, not the underlying fields, for pending changes.
// Only compare recognised additions. Never forward a note or category.
function receipt(summary: string) {
  const match = /^Add (?:a )?(\d+(?:\.\d+)?) ([A-Z]{3}) (in income|payment|refund received|refund paid)(?: (?:from|to) ("(?:[^"\\]|\\.)*"))? on (\d{4}-\d\d-\d\d)\b/.exec(summary)
  if (!match || sensitive(match[0])) return
  const [, amount, currency, kind, name, day] = match
  const party: string = name ? JSON.parse(name) : ''
  return { amount: amount!, currency: currency!, day: day!, kind, party, text: match[0] + '.' }
}

// A similar payment isn't proof of a duplicate. Leave both decisions to the member.
export async function earlierPayment(tools: PluginTools, request: string, session: string, turn: string, message: string) {
  try {
    const waiting = await tools.pending?.('money')
    const mine = receipt(waiting?.find(r => r.item.id === request)?.item.summary ?? '')
    if (!mine) return
    const { day, amount, currency, kind, party } = mine
    const from = localDay(day + 'T12:00:00', -7)
    const to = localDay(day + 'T12:00:00', 7)
    for (const { item } of waiting ?? []) {
      if (item.turn === turn || item.id === request) continue
      const old = receipt(item.summary)
      if (!old || old.kind !== kind || old.day < from || old.day > to) continue
      const sameParty = old.party.toLowerCase() === party.toLowerCase()
      const sameValue = old.amount === amount && old.currency === currency
      const correction = item.session === session && old.day === day &&
        (sameParty && !!party && (!quoted(message, party) || numbers(message).some(n => n.amount === minor(old.amount))) ||
          sameValue && !numbers(message).length)
      if (sameParty && sameValue || correction) {
        return 'Also waiting: ' + old.text + ' If this is the same payment, cancel one of them.'
      }
    }
    const output = await tools.call('money', 'list', { from, to }, session, turn)
    if (!('result' in output) || !Array.isArray(output.result)) return
    const direction = kind === 'in income' || kind === 'refund received' ? 'in' : 'out'
    const saved = output.result.find(e => e.status === 'done' && e.direction === direction &&
      e.kind === (kind === 'in income' ? 'income' : kind === 'payment' ? 'spending' : 'refund') &&
      e.currency === currency && e.amount === amount && e.party.toLowerCase() === party.toLowerCase())
    if (saved) return 'Money already has ' + [party, amount + ' ' + currency, saved.day].filter(Boolean).join(' · ') +
      '. If this is the same payment, cancel the new request.'
  } catch { /* The new request is already safe in Money. */ }
}

// An unambiguous correction to the preceding pending receipt cannot be
// edited in place. Propose the replacement and identify the original.
export async function correctPayment(tools: PluginTools, fix: { person: string, amount: string }, message: string,
  previous: { id: string, user: string }, session: string, turn: string) {
  try {
    const waiting = (await tools.pending?.('money'))?.filter(r => r.item.turn === previous.id && r.item.session === session)
    const old = waiting?.length === 1 && receipt(waiting[0]!.item.summary)
    const named = fix.person && quoted(message, fix.person) ? fix.person : ''
    const minorAmount = minor(fix.amount)
    const stated = minorAmount && numbers(message).some(n => n.amount === minorAmount) ? display(minorAmount).replaceAll(',', '') : ''
    if (!waiting?.length && stated && tools.catalog.some(t => t.plugin === 'money' && t.command === 'edit' && t.requiresApproval)) {
      // Only edit an approved receipt if the previous amount and party
      // uniquely identify it in the member's words.
      const listed = await tools.call('money', 'list', {}, session, turn)
      if (!('result' in listed) || !Array.isArray(listed.result)) return
      const matches = listed.result.filter(e => e.kind === 'income' && e.status === 'done' && e.party &&
        (named ? quoted(e.party, named) && quoted(named, e.party) : quoted(previous.user, e.party)) &&
        numbers(message).some(n => n.amount === minor(e.amount) && n.amount !== minorAmount))
      if (matches.length !== 1) return
      const { id, version } = matches[0]
      const edit = await tools.call('money', 'edit', { id, version, amount: stated }, session, turn)
      if ('pending' in edit) return sentForReview(1)
      return
    }
    if (!old || !old.party || old.kind !== 'in income') return
    const party = named || old.party
    const amount = stated || old.amount
    if (party === old.party && amount === old.amount) return
    if (!tools.catalog.some(t => t.plugin === 'money' && t.command === 'add' && t.requiresApproval)) return
    const output = await tools.call('money', 'add', { direction: 'in', party, amount, day: old.day, currency: old.currency }, session, turn)
    if ('pending' in output) return sentForReview(1) + '\nAlso waiting: ' + old.text + ' Cancel the earlier request if the new one replaces it.'
  } catch { return 'I couldn’t send that correction to Money.' }
}

// The rest of a part payment is usually already a deal. The member decides.
async function earlierDeal(tools: PluginTools, client: string, request: string, session: string, turn: string) {
  try {
    const waiting = (await tools.pending?.('deals'))?.find(({ item }) => item.id !== request &&
      item.summary.startsWith('Add ') && item.summary.toLowerCase().includes(' for ' + client.toLowerCase() + ' · '))
    const output = await tools.call('deals', 'overview', { client }, session, turn)
    const open = 'result' in output ? (output.result as { pipeline: { deals: { title: string, amount: string }[] }[] })
      .pipeline.flatMap(group => group.deals)[0] : undefined
    const known = open ? 'Deals already has ' + [client, open.title, open.amount].filter(Boolean).join(' · ') + '.' :
      waiting && 'Also waiting: ' + waiting.item.summary + '.'
    if (known && !sensitive(known)) return known + ' If this is the same job, cancel the new request.'
  } catch { /* The new request is already safe in Deals. */ }
}

// If the first call only acknowledged a statement, the independent classifier
// may still have verified one new transfer. Never turn a correction or repeat
// into an addition, or bypass a plugin's approval requirement.
export async function proposeMissed(tools: PluginTools, fact: Observation, message: string, usual: string, session: string, turn: string) {
  if (!fact.amount || fact.action !== 'add' || fact.replaces || fact.intent && !['new', 'partial', 'sale-then-payment'].includes(fact.intent)) return
  const debt = fact.kind === 'unpaid'
  if (debt ? !fact.person || !quoted(message, fact.person) : fact.kind !== 'payment' || !fact.flow || !fact.validFrom) return
  const plugin = debt ? 'deals' : 'money'
  if (!tools.catalog.some(t => t.plugin === plugin && t.command === 'add' && t.requiresApproval)) return
  const currency = fact.currency || (debt ? usual : '')
  if (!currency) return { notice: currencyQuestion }
  const returned = fact.amount.startsWith('-')
  const amount = display(fact.amount.replace(/^-/, '')).replaceAll(',', '')
  const args = debt ? { client: fact.person, title: fact.text, value: amount, currency } : {
    amount, currency, direction: returned || fact.flow === 'expense' ? 'out' : 'in', day: fact.validFrom,
    ...(fact.person && { party: fact.person }), ...(returned || fact.flow === 'refund' ? { kind: 'refund' } : {})
  }
  try {
    const result = await tools.call(plugin, 'add', args, session, turn)
    if ('pending' in result) return { pending: result.pending,
      notice: debt ? await earlierDeal(tools, fact.person!, result.pending, session, turn) : await earlierPayment(tools, result.pending, session, turn, message) }
  } catch (error) {
    if (debt && error instanceof Error && error.message.startsWith('Client not found.')) return { notice: missingClient }
  }
  return { notice: 'I couldn’t send that change for review.' }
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
