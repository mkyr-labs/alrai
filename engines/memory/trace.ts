import { appendFileSync, rmSync } from 'node:fs'
import { pathIn } from '@alrai/kit'
import type { Context, Notes, Query } from './types.ts'
import type { Turn } from './sessions.ts'
import type { Memory } from './index.ts'

const file = 'memory/trace.jsonl'
export function clearTrace(home: string) {
  rmSync(pathIn(home, file), { force: true })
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
const kinds = 'payment undated income expense return refund detail person rate unpaid ending percent currency event preference decision pattern'
const actions = 'add change remove repeat none keep'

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
      when: span(f?.when), amount: amount(f?.amount), currency: currency(f?.currency),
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
