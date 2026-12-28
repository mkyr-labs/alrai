import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { pathIn } from '@alrai/kit'
import { minor } from './money.ts'
import type { Context, Notes, Query } from './types.ts'
import type { Turn } from './sessions.ts'
import type { Memory } from './index.ts'

const file = 'memory/trace.jsonl'
export function clearTrace(home: string) {
  rmSync(pathIn(home, file), { force: true })
}

// Erase source turns, actual uses and card decisions. An unrelated
// turn may have seen the ID in its candidate list. Blank just that
// slot so the remaining numbered picks still point at the same facts.
export function forgetTrace(memory: Memory, fact: string, source: string, value: string) {
  const path = pathIn(memory.home, file)
  if (!existsSync(path)) return
  const turns = new Set([source, ...memory.db.prepare('SELECT turn FROM mentions WHERE fact=?').all(fact).map(r => r.turn)])
  const cards = new Set(memory.db.prepare('SELECT id FROM suggestions WHERE fact=?').all(fact).map(r => r.id))
  const kept: string[] = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line) continue
    try {
      const row = JSON.parse(line)
      if (row.card) {
        if (!cards.has(row.card)) kept.push(line)
        continue
      }
      const selected = (id: unknown) => id === fact || typeof id === 'number' && row.candidates[id - 1] === fact
      const unlinked = !row.saved.length && !row.used.length && !row.cards.length
      if (value && unlinked && (row.memory.labels.some((l: Labels) => [l.amount, l.unit_price, l.total].some(v => minor(amount(v) ?? '') === value)) ||
          row.checked.some((f: Labels) => String(f.minor).replace(/^-/, '') === value))) continue
      if (turns.has(row.turn) || row.saved.some(selected) || row.used.some(selected) ||
          row.cards.some((c: { fact: string }) => selected(c.fact)) ||
          row.chat.matches.some(selected) || row.memory.matches.some(selected) ||
          row.memory.labels.some((l: Labels) => selected(l.replaces) || selected(l.price)) ||
          row.checked.some((f: Labels) => selected(f.replaces))) continue
      row.candidates = row.candidates.map((id: string) => id === fact ? null : id)
      kept.push(JSON.stringify(row))
    } catch { /* Do not retain an incomplete record with unverifiable references. */ }
  }
  if (kept.length) writeFileSync(path, kept.join('\n') + '\n', { mode: 0o600 })
  else clearTrace(memory.home)
}

// Never copy a provider payload, error, filename or free-text field here.
// The replay can rejoin offsets to a local transcript by the turn ID.
const safeId = (id: unknown) => typeof id === 'string' && /^[ftp][a-f0-9]{32}$/.test(id) ? id : undefined
const choice = (value: unknown, allowed: string) =>
  typeof value === 'string' && allowed.split(' ').includes(value) ? value : undefined
const day = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? value : undefined
const amount = (value: unknown) => typeof value === 'string' && /^-?\d[\d,.]{0,11}$/.test(value) ? value : undefined
const currency = (value: unknown) => typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : undefined
const pick = (value: unknown) => safeId(value) ?? (/^\d{1,5}$/.test(String(value)) ? Number(value) : undefined)
const picks = (values: unknown) => Array.isArray(values) ? values.slice(0, 100).map(pick) : []
const operations = 'remember recall rate income expense percent status'
const kinds = 'sale tentative payment undated income expense return refund detail person rate unpaid ending percent currency event preference decision pattern'
const actions = 'add change remove repeat none keep new same correction detail sale-then-payment partial'

function append(home: string, entry: object) {
  appendFileSync(pathIn(home, file), JSON.stringify(entry) + '\n', { mode: 0o600 })
}

export function traceDecision(home: string, card: string, decision: 'accept' | 'reject', edited: boolean) {
  if (process.env.ALRAI_TRACE !== '1') return
  try { append(home, { card: safeId(card), decision: choice(decision, 'accept reject'), edited }) }
  catch { /* An optional diagnostic must not fail an approval. */ }
}

type Labels = Record<string, unknown>
export function traceTurn(memory: Memory, turn: Turn, context: Context, notes: Notes, raw: Labels | undefined,
  command: Query | undefined, marker: string, chatCount: number, lookupIds: string[] | undefined,
  timing: number[], warning: boolean) {
  if (process.env.ALRAI_TRACE !== '1' || raw?.type === 'secret' || notes.secret) return
  try {
    const span = (value: unknown) => {
      if (typeof value !== 'string' || !value) return
      const start = turn.user.indexOf(value)
      return start < 0 ? null : [start, start + value.length]
    }
    const candidates = context.facts.map(f => safeId(f.id))
    const selection = (data?: Labels | Query) => ({
      operation: choice(data?.operation, operations), scope: choice(data?.scope, 'party all topic'),
      language: choice(data?.language, 'en de fr es it pt nl'), matches: picks(data?.matches),
      subject: span(data?.subject), period: span(data?.period), request: span(data?.request)
    })
    const labels = Array.isArray(raw?.facts) ? raw.facts.slice(0, 12).map((f: Labels) => ({
      kind: choice(f?.kind, kinds), action: choice(f?.action, actions), replaces: pick(f?.replaces), price: pick(f?.price),
      page: context.pages.findIndex(p => p.address === f?.about), quote: span(f?.quote), person: span(f?.person),
      when: span(f?.when), amount: amount(f?.amount), quantity: amount(f?.quantity),
      unit_price: amount(f?.unit_price), total: amount(f?.total), currency: currency(f?.currency),
      valid_from: day(f?.valid_from), valid_until: day(f?.valid_until)
    })) : []
    const checked = notes.facts.map(f => ({
      kind: choice(f.kind, kinds), action: choice(f.action, actions), replaces: safeId(f.replaces),
      flow: choice(f.flow, 'income expense refund'), day: day(f.validFrom), until: day(f.validUntil),
      minor: amount(f.amount), currency: currency(f.currency), quote: span(f.quote)
    }))
    const saved = memory.db.prepare('SELECT id FROM facts WHERE turn=?').all(turn.id).map(f => safeId(f.id))
    const cards = memory.db.prepare("SELECT id,fact FROM suggestions WHERE turn=? AND status<>'repeat'").all(turn.id)
      .map(s => ({ id: safeId(s.id), fact: safeId(s.fact) }))
    append(memory.home, {
      turn: safeId(turn.id), candidates, chatCount, timingMs: timing.map(n => Math.round(n)),
      chat: { marker: choice(marker, 'social draft status reply lookup'), ...selection(command),
        refund: command?.refund, total: command?.total, unit: choice(command?.unit, 'day week month year hour') },
      memory: { type: choice(raw?.type, 'question request statement correction mixed social'),
        confirmation: choice(raw?.confirmation, 'same new unclear'), ...selection(raw), labels },
      checked, saved, cards, used: picks(notes.usedFacts ?? lookupIds),
      outcome: warning ? 'extraction-error' : notes.paymentIssue ?? (notes.missingFact ? 'unverified' :
        cards.length ? 'proposed' : saved.length ? 'remembered' : turn.notice ? 'clarification' :
          checked.length ? 'repeat' : labels.length ? 'filtered' : command ? 'lookup' : 'no-facts')
    })
  } catch { /* No diagnostic failure should interrupt a chat or log raw errors. */ }
}
