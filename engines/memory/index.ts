import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Lookup, database, id, label, localDay, mapPath, now, pages, pathIn, readPage, transaction, writePage, type Item, type Page, type Related } from '@alrai/kit'
import { append, sessions, turns, type Turn } from './sessions.ts'
import { openSchema } from './schema.ts'
import { clearTrace, forgetTrace, traceDecision } from './trace.ts'
export { clearTrace, traceTurn } from './trace.ts'
import { recall } from './recall.ts'
import { changedDay, changedTime, hasSchedule, locate, matchStatement, rendered, ruleOnPage, sameRule, scheduled, selectedTime, statements, substitute } from './statements.ts'
import { datedLine, midnight, period, receiptDescription, validDay } from './dates.ts'
import { answerFromMemory, currencies, currencyFor, debtTerms, display, editedAmount, measureText, numbers, orderTerms, priceChange, sameAmount, unknownPrice, usualCurrencyNote, withoutParty } from './money.ts'
import { itemWords } from './items.ts'
import { continuesReceipt, quoted } from './details.ts'
import type { Action, Context, Episode, Fact, Notes, Observation, Suggestion } from './types.ts'

export type * from './types.ts'
export type { Turn }
export { turns, sessions } from './sessions.ts'
export { continuesReceipt, ground, markUsualCurrency, quoted, statedAmount } from './details.ts'
export { itemWords } from './items.ts'
export { hasSchedule } from './statements.ts'
export { answerFromMemory, currencies, currencyFor, currencyReply, display, financeNotice, measureText, minor, numbers, possibleTotal, quotedCurrency, sameAmount, unknownPrice, verifyAmount, withoutParty } from './money.ts'
export { period, asksForPresent, lookupText, dayReply, addedDay } from './dates.ts'

const file = 'memory/memory.sqlite'

// Read without opening Memory, which also migrates, reflects and refreshes the lookup.
export function memoryDigest(home: string, at: string, source: string | string[] | false = localDay(at, -1)) {
  const path = pathIn(home, file)
  if (!existsSync(path)) return { pending: 0, learned: [], forgotten: [] }
  // SQLite needs write access to roll back an interrupted transaction before reading.
  const db = new DatabaseSync(path, { readOnly: !existsSync(path + '-journal'), timeout: 5000 })
  try {
    db.exec('BEGIN')
    const pending = db.prepare("SELECT count(*) AS n FROM suggestions WHERE status IN ('pending','unclear')").get()!
    // Missing facts can also mean the database was recreated. Only Forget leaves this marker.
    const forgotten = Array.isArray(source) ? db.prepare(`SELECT ids.value AS id FROM json_each(?) ids
      JOIN state ON state.name = 'forgotten:' || ids.value`).all(JSON.stringify(source)).map(row => String(row.id)) : []
    const rows = source === false ? [] : Array.isArray(source)
      ? db.prepare(`SELECT id, text FROM facts WHERE id IN (SELECT value FROM json_each(?)) AND id NOT IN (${rejected})`).all(JSON.stringify(source))
      : db.prepare(`SELECT id, text FROM facts WHERE created >= ? AND created < ?
          AND id NOT IN (${rejected}) AND replacedBy IS NULL AND (validUntil IS NULL OR validUntil > ?) ORDER BY created DESC, rowid DESC`)
        .all(midnight(source), midnight(localDay(midnight(source), 1)), at)
    const learned = rows.map(row => ({ id: String(row.id), text: String(row.text) }))
    return { pending: Number(pending.n), learned, forgotten }
  } finally { db.close() }
}

const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')
const lines = (text: string) => text.split(/\r?\n/)
const waiting = 'Waiting for your OK: '
// A decision applies to one Map page. The underlying detail is rejected
// only after every proposal for it has been declined.
const rejected = `SELECT s.fact FROM suggestions s WHERE s.status='rejected' AND s.fact IS NOT NULL AND NOT EXISTS
  (SELECT 1 FROM suggestions other WHERE other.fact=s.fact AND other.status IN ('accepted','pending'))`

function datedKey(key: string, day: string) {
  return key.replace(/^(\S+ )\d{4}-\d\d-\d\d /, (_, flow) => flow + day + ' ')
}

type Receipt = Pick<Fact, 'text' | 'flow' | 'currency' | 'amount' | 'person' | 'role'> & Partial<Pick<Observation, 'when' | 'quote' | 'intent'>>
type StoredReceipt = Receipt & Pick<Fact, 'kind' | 'validFrom'> & { validUntil?: string | null }
export interface Snapshot {
  map: Page[]
  versions: Fact[]
  revision: string
}

type Transfer = Pick<Fact, 'kind' | 'amount' | 'flow' | 'person'>
export function needsDirection(f: Transfer): f is Transfer & { kind: 'event', amount: string, person: string } {
  return f.kind === 'event' && !!f.amount && !f.flow && !!f.person
}

const duplicateQuestion = 'Is this the same '
const paymentRemoved = 'That payment was removed. To save it again, send the correct amount, currency, date and who paid whom.'
function notice(turn: Turn, line: string) {
  turn.notice = turn.notice ? turn.notice + '\n' + line : line
}

function counted(turn: Turn, f: Fact) {
  const who = f.person ? f.person + ', ' : ''
  notice(turn, (f.pending ? 'Pending approval: ' : 'Already in memory: ') + who + display(f.amount!, f.currency ?? '') + ', ' +
    localDay(f.validFrom) + ', counted once.')
}

function paymentKey(item: Receipt, day: string) {
  return [item.flow, day, item.currency, item.amount, normalize(item.person || '')].join(' ').trimEnd()
}

// A card can suggest a unit for a new receipt. It is not evidence
// against a matching debt or a receipt, even after a same/new question.
function statedCurrency(item: Receipt) {
  return item.currency && !item.text.includes(item.currency + usualCurrencyNote) ? item.currency : null
}

// Reserve a one-off debt for at most one receipt, after checking the
// whole turn. Prefer an exact settlement over a nearby estimate. Never
// let extraction order choose between equally plausible payments.
function linkDebt(debt: Fact, items: Observation[], all: Fact[]) {
  const candidates = items.filter(p => p.kind === 'payment' && p.replaces === debt.id)
  const terms = debtTerms(debt)
  const eligible = candidates.filter(p => {
    if (!terms || debt.validUntil || normalize(debt.person ?? '') !== normalize(p.person ?? '') ||
        p.flow !== 'income' || !p.amount || p.intent === 'partial' ||
        terms.currency && p.currency !== terms.currency && statedCurrency(p)) return false
    // A selected estimate without a payer needs independent evidence.
    // Require a shared phrase unique to this debt, never just a figure.
    if (!debt.person) {
      const words = itemWords(p.quote, [p.when, p.currency].join(' '))
      const phrases = words.slice(1).map((w, i) => words[i] + ' ' + w)
      // A selected topic can itself be the brand. Require the exact
      // named subject at the head of both receipts and a unique debt.
      const subject = p.settlementSubject
      const named = subject && (/^\p{Lu}\p{L}{2,}$/u.test(subject) && p.quote.startsWith(subject + ' ') &&
        debt.text.startsWith(subject + ' ') || debt.about.endsWith('/income') && subject.length >= 5 &&
        itemWords(p.quote)[0] === subject && itemWords(debt.text).includes(subject))
      const matches = all.filter(f => {
        if (f.kind !== 'unpaid' || f.validUntil) return false
        if (named && quoted(f.text, subject)) return true
        if (f.person) return false
        const topic = itemWords(f.text, terms.currency).join(' ')
        return phrases.some(phrase => quoted(topic, phrase))
      })
      if (matches.length !== 1 || matches[0]?.id !== debt.id) return false
    }
    const paid = BigInt(p.amount), expected = BigInt(terms.amount)
    if (paid * 5n < expected * 4n || paid * 5n > expected * 6n) return false
    if (paid !== expected && all.some(f => f.kind === 'unpaid' && !f.validUntil && f.id !== debt.id &&
        f.person === debt.person && sameAmount({ amount: p.amount, currency: statedCurrency(p) }, f.text))) return false
    // "1800 of 2000" identifies the face value as well as a part payment.
    return paid >= expected || !sameAmount({ amount: terms.amount, currency: null }, p.quote)
  })
  const exact = eligible.filter(p => p.amount === terms?.amount)
  const choices = exact.length ? exact : eligible
  for (const p of candidates) {
    if (choices.length === 1 && choices[0] === p) {
      p.action = 'change'
      p.about = debt.about
      if (terms?.currency && !statedCurrency(p)) {
        if (p.currency) p.text = p.text.replace(p.currency + usualCurrencyNote, terms.currency)
        p.currency = terms.currency
      }
      p.reason = 'Approving this payment will close the debt “' + debt.text + '”.'
    } else {
      p.action = 'add'
      p.replaces = p.oldLine = ''
      if (choices.length !== 1 && !debt.validUntil) p.reason = 'This payment leaves “' + debt.text + '” open and unchanged.'
    }
  }
}

// Compare the item, not the entire sentence. A date, a greeting or a
// different verb is not evidence that a second transaction took place.
function sameReceipt(f: StoredReceipt, item: Receipt, day: string, together = false) {
  if (f.kind !== 'payment' || f.validUntil || f.flow !== item.flow || f.amount !== item.amount) return false
  if (f.currency && f.currency !== item.currency && statedCurrency(item)) return false
  const old = normalize(f.person || ''), next = normalize(item.person || '')
  const name = old.length > next.length ? old : next
  const short = old.length > next.length ? next : old
  if (short && short !== name && (short.includes(' ') || !name.startsWith(short + ' '))) return false
  const previous = localDay(f.validFrom)
  if (together && previous !== day) return false
  if ((item.intent === 'new' || item.intent === 'repeat' && item.when) && previous.slice(0, 7) !== day.slice(0, 7)) return false
  if (name && !short && !quoted(old ? item.text : f.text, name)) return false
  function parts(line: Receipt) {
    const body = withoutParty(line.text.replace(usualCurrencyNote, '').replace(/\b\d{4}-\d\d-\d\d\b/g, ''), line.when)
    const amount = numbers(body).find(n => n.amount === line.amount?.replace(/^-/, ''))
    const after = amount ? body.slice(amount.index + amount.raw.length) : ''
    const omit = [name, line.currency].join(' ')
    return { words: itemWords(after, omit), digits: numbers(after).map(n => n.raw), full: itemWords(body, omit) }
  }
  const a = parts(f), b = parts(item)
  const differs = (x: string[], y: string[]) => x.some(w => !y.includes(w))
  if (a.digits.length && b.digits.length && a.digits.join() !== b.digits.join()) return false
  if (a.words.length && b.words.length && differs(a.words, b.words) && differs(b.words, a.words) &&
      !((item.intent === 'same' || item.intent === 'repeat') && a.words.filter(w => b.words.includes(w)).length >= 2)) return false
  if (together && a.full.join() !== b.full.join()) return false
  if (!name && differs(a.full, b.full) && differs(b.full, a.full)) {
    const left = orderTerms(f), right = orderTerms(item)
    if (!left?.item.length || !right?.item.length || left.unit !== right.unit || left.count !== right.count ||
        differs(left.item, right.item) && differs(right.item, left.item)) return false
  }
  if (previous !== day) return name ? 'other-day' : false
  if (f.currency !== item.currency || short && old !== next) return 'ask'
  // Name resolution can expand a short form before comparison.
  if (item.quote && name.includes(' ') && !quoted(item.quote, name) && quoted(item.quote, name.split(' ')[0]!)) return 'ask'
  if (item.quote && differs(parts({ ...item, text: item.quote }).full, a.full)) return 'ask'
  return a.full.join() === b.full.join() && a.digits.join() === b.digits.join() ? true : 'ask'
}

function approvalNotice(items: Suggestion[]) {
  const pages = [...new Set(items.map(s => label(s.about)))]
  return pages.length ? waiting + pages.join(', ') + '.' : undefined
}

export class Memory {
  readonly home: string
  readonly db: DatabaseSync
  readonly index: Lookup
  private readonly warnings = new Set<string>()

  private warn = (message: string) => {
    if (!this.warnings.has(message)) console.warn(message)
    this.warnings.add(message)
  }

  mapPages() {
    return pages(this.home, this.warn)
  }

  // Validate evidence against the unmodified Map first. Hide the exact
  // superseded line only when assembling the price list.
  pricePages(map: Page[], day = localDay(now(this.home))) {
    // Approved dated lines are for the member to read. The new price
    // has its own typed record. Use only its predecessor before the date.
    const dated = this.db.prepare(`SELECT s.fact,s.about,s.beforeText,s.afterText,s.status,f.validFrom FROM suggestions s
      JOIN facts f ON f.id=s.fact WHERE f.kind='rate' AND f.validFrom>f.created
      AND s.action='change' AND (s.status='pending' OR s.status='accepted' AND s.afterText<>f.text)`).all()
    const changes = this.suggestions().filter(s => s.action === 'change' && s.beforeText)
    const pending = new Set(dated.filter(row => row.status === 'pending').map(row => row.fact))
    return map.map(page => {
      let text = page.text
      const scheduled = new Map<string, string>()
      for (const row of dated) {
        const old = String(row.status === 'pending' ? row.beforeText : row.afterText)
        if (page.address === row.about && matchStatement(text, [old])) {
          const before = (day || localDay(now(this.home))) < localDay(String(row.validFrom)) ? String(row.beforeText) : ''
          if (before) scheduled.set(before, String(row.fact))
          if (old !== before) text = substitute(text, old, before)
        }
      }
      for (const s of changes) {
        if (pending.has(s.fact)) continue
        if (page.address === s.about && matchStatement(text, [s.beforeText])) text = substitute(text, s.beforeText, '')
      }
      return { ...page, text, scheduled }
    })
  }

  constructor(home: string) {
    this.home = home
    if (!existsSync(pathIn(home, file))) clearTrace(home)
    this.db = database(home, file)
    openSchema(this.db)
    // Older versions dismissed just the Map line. Keep the decision and
    // the original row for history, but release its active key as well.
    const obsolete = this.db.prepare(`SELECT id FROM facts WHERE validUntil IS NULL AND id IN (${rejected})`).all()
    if (obsolete.length) transaction(this.db, () => {
      for (const row of obsolete) this.retireRejected(String(row.id))
    })
    this.index = new Lookup(home)
    this.refresh()
  }

  close() {
    this.db.close()
    this.index.close()
  }

  facts(history = false): Fact[] {
    const at = now(this.home)
    const rows = this.db.prepare(`SELECT *, CASE WHEN kind='payment' AND id IN (
      SELECT fact FROM suggestions WHERE status IN ('pending','superseded')
    ) THEN 1 ELSE 0 END AS pending, id IN (
      SELECT fact FROM suggestions WHERE correction=1 AND status IN ('pending','accepted')
    ) AS corrected FROM facts WHERE id NOT IN (${rejected}) ` + (history ? '' :
      'AND validFrom <= ? AND (validUntil IS NULL OR validUntil > ?) ') + 'ORDER BY created DESC, rowid DESC')
    const facts = rows.all(...(history ? [] : [at, at])) as unknown as Fact[]
    // Older versions saved the approved wording without changing the
    // payment date. Honor an explicit date heading on that exact approval
    // without rewriting old rows or interpreting arbitrary chat text.
    for (const f of facts) {
      if (f.kind !== 'payment') continue
      const day = f.text.match(/^(\d{4}-\d\d-\d\d):\s/)?.[1]
      if (!day || f.key.startsWith(f.flow + ' ' + day + ' ') || !validDay(day)) continue
      if (!this.db.prepare("SELECT 1 FROM suggestions WHERE fact=? AND afterText=? AND status='accepted'").get(f.id, f.text)) continue
      f.validFrom = midnight(day)
      f.key = datedKey(f.key, day)
    }
    return facts
  }

  // Pending receipts appear in Approvals, not a second time in saved memory.
  visibleFacts() {
    return this.facts(true).filter(f => !f.pending && f.kind !== 'undated')
  }

  // Share one evidence pass within a turn. Chat can yield to the member
  // or another process during either model call. Recheck Map contents
  // and both local and external SQLite writes before reusing the result.
  snapshot(previous?: Snapshot, map = this.mapPages()): Snapshot {
    const revision = String(this.db.prepare("SELECT total_changes() || ':' || data_version AS revision FROM pragma_data_version").get()!.revision)
    if (previous?.revision === revision && previous.map.length === map.length &&
        map.every((p, i) => previous.map[i]!.address === p.address && previous.map[i]!.text === p.text)) return previous
    return { map, revision, versions: this.evidence(map) }
  }

  // A hand edit ends the previous approval or correction as evidence.
  // Removing the whole Map must not erase the independent memory.
  evidence(pages: Page[]) {
    const changes = this.db.prepare("SELECT * FROM suggestions WHERE status IN ('accepted','pending')").all()
    const facts = this.facts(true)
    const byId = new Map(facts.map(f => [f.id, f]))
    const byPage = new Map(pages.map(page => [page.address, page]))
    const contents = new Map<string, Set<string>>()
    const stale = new Set(changes.filter(s => {
      const page = byPage.get(String(s.about))
      const line = String(s.status === 'accepted' ? s.afterText : s.action === 'add' ? '' : s.beforeText)
      if (!page || !line) return false
      let exact = contents.get(page.address)
      if (!exact) contents.set(page.address, exact = new Set(lines(page.text)))
      if (exact.has(line) || matchStatement(page.text, [line])) return false
      const fact = byId.get(String(s.fact))
      // An approved edit may contain multiple sentences inside a
      // paragraph. Require the exact sequence at statement boundaries.
      if (s.status === 'accepted' && page.text.includes(line)) {
        const parts = statements(page.text)
        if (parts.some(p => page.text.startsWith(line, p.start) &&
          parts.some(end => end.start + end.source.length === p.start + line.length))) return false
      }
      if (s.status === 'accepted' && fact?.kind === 'payment') {
        const match = lines(page.text).filter(l => sameAmount(fact, l) &&
          !changes.some(other => other !== s && other.about === s.about && other.afterText === l))
        if (match.length === 1) {
          fact.text = match[0]!
          return false
        }
      }
      return true
    }).map(s => s.fact))
    const available = facts.filter(f => f.replacedBy || !stale.has(f.id))
    // Older approvals could append a two-sentence change as a current
    // rate after the interval parser rejected the second sentence.
    // Recover only an unambiguous date and matching handwritten offer.
    for (const f of available) {
      if (f.kind !== 'rate' || !f.amount || f.validUntil || f.validFrom !== f.created) continue
      const parts = statements(f.text)
      const first = parts[0]?.source
      if (parts.length !== 2 || !first || !sameAmount(f, first) || period(f.text, f.created)?.from !== '') continue
      const start = period(first, f.created)?.from
      if (!start || start <= localDay(f.created)) continue
      const body = byPage.get(f.about)?.text
      if (!body?.includes(f.text)) continue
      const offer = priceChange(body, { ...f, quote: f.text, oldLine: '' }, true)
      if (!offer) continue
      f.validFrom = midnight(start)
      f.previousOffer = offer.before
      f.currency = offer.currency
    }
    // Earlier split receipts sometimes kept only the amount clause.
    // Read the original sentence to check that both parts share a payer.
    // This is a lookup only. Never rewrite a member's approved wording.
    const fragments = available.filter(f => !f.person && f.kind === 'payment' && !f.validUntil &&
      /^\d{4}-\d\d-\d\d: [£€$]?\d/.test(f.text))
    if (fragments.length) {
      const byTurn = new Map<string, Fact[]>()
      for (const f of available) if (f.kind === 'payment' && !f.validUntil && f.person) {
        const group = byTurn.get(f.turn) ?? []
        group.push(f)
        byTurn.set(f.turn, group)
      }
      for (const fragment of fragments) {
        const siblings = byTurn.get(fragment.turn)
        if (siblings?.length !== 1 || !fragment.source.startsWith('chat:')) continue
        const first = siblings[0]!
        if (first.flow !== fragment.flow || first.currency !== fragment.currency ||
            localDay(first.validFrom) !== localDay(fragment.validFrom)) continue
        if (this.db.prepare("SELECT 1 FROM state WHERE name='forgotten:' || ?").get(fragment.turn)) continue
        const message = turns(this.home, fragment.source.slice(5), this.warn).find(t => t.id === fragment.turn)?.user
        if (!message) continue
        const lead = receiptDescription(first.text, localDay(first.validFrom), first.created)
        if (continuesReceipt(message, lead, fragment.text.slice(12), first.created)) fragment.person = first.person
      }
    }
    return available
  }

  // A payment card is a reference. Only approval snapshots the actual
  // Map line for later edits, corrections and Forget.
  private cards(id?: string): Suggestion[] {
    const rows = this.db.prepare(`SELECT s.*, f.text AS receipt FROM suggestions s
      LEFT JOIN facts f ON f.id=s.fact AND f.kind='payment' AND s.status='pending'
      WHERE s.status IN ('pending','unclear') AND (? IS NULL OR s.id=?) ORDER BY s.rowid`).all(id ?? null, id ?? null)
    return rows.map(({ receipt, ...s }) => ({
      ...s, beforeText: !id && s.status === 'unclear' ? '' : s.beforeText, afterText: receipt ?? s.afterText
    })) as unknown as Suggestion[]
  }

  suggestions() { return this.cards() }

  // Keep the original transcript intact. Only outstanding proposals
  // should still ask for approval when the conversation is displayed.
  visibleTurns(session: string, pending = this.suggestions()) {
    const history = turns(this.home, session, this.warn)
    const removed = this.db.prepare(`SELECT s.turn FROM suggestions s JOIN facts f ON f.id=s.fact
      WHERE s.source=? AND s.status='rejected' AND f.kind='payment' AND f.id IN (${rejected})`).all('chat:' + session)
    const dismissed = new Set(removed.map(s => s.turn))
    for (const turn of history) {
      if (typeof turn.notice === 'string' && turn.notice.startsWith(waiting)) {
        turn.notice = approvalNotice(pending.filter(s => s.turn === turn.id))
      }
      if (dismissed.has(turn.id)) notice(turn, paymentRemoved)
    }
    return history
  }

  // Keep the dismissed page intact. A copy of the exact old rule there
  // is not a second current value when a sibling card was accepted.
  declinedCopies(at: string) {
    return this.db.prepare(`SELECT s.about,s.beforeText FROM suggestions s JOIN facts f ON f.id=s.fact
      WHERE s.status='rejected' AND s.beforeText<>'' AND f.validFrom<=?
        AND EXISTS (SELECT 1 FROM suggestions WHERE fact=s.fact AND status='accepted')`).all(at)
  }

  approval(fact: string) {
    const row = this.db.prepare("SELECT status,about,afterText FROM suggestions WHERE fact=? AND status IN ('accepted','pending') ORDER BY status, rowid DESC").get(fact)
    if (row?.status === 'pending') return waiting + label(String(row.about)) + '.'
    const page = row && readPage(this.home, String(row.about))
    if (page && row?.status === 'accepted' && row.afterText &&
        this.evidence([page]).some(f => f.id === fact && !f.replacedBy)) {
      return 'Saved to ' + label(String(row.about)) + '.'
    }
    return 'I can’t confirm that on your Map.'
  }

  private currentSummaries() {
    return this.db.prepare(`SELECT * FROM summaries s WHERE NOT EXISTS (
      SELECT 1 FROM mentions m JOIN facts f ON m.fact=f.id WHERE m.turn=s.turn AND f.validUntil <= ? AND f.id NOT IN (${rejected})
    ) ORDER BY at DESC,rowid DESC`).all(now(this.home))
  }

  episodes(current = false): Episode[] {
    const groups = new Map<string, Episode>()
    const rows = current ? this.currentSummaries() : this.db.prepare(
      'SELECT * FROM summaries ORDER BY at DESC,rowid DESC').all()
    for (const row of rows) {
      if (!row.summary) continue
      const session = String(row.session)
      const day = localDay(String(row.at))
      for (const scope of ['session', 'day'] as const) {
        const name = scope === 'session' ? session : day
        const id = scope + '-' + name
        const item = groups.get(id) ?? { id, scope, name, summary: '', at: String(row.at), sources: [] as string[] }
        if (item.summary.length < 1200) item.summary = (item.summary + '\n' + day + ' ' + row.summary).trim().slice(0, 1200)
        if (!item.sources.includes('chat:' + session)) item.sources.push('chat:' + session)
        groups.set(id, item)
      }
    }
    return [...groups.values()]
  }

  refresh(rebuild = false) {
    const today = localDay(now(this.home))
    const map = this.mapPages()
    if (this.db.prepare("SELECT value FROM state WHERE name='night'").get()?.value !== today) this.reflect(map)
    const facts: Item[] = this.facts(true).map(f => ({
      address: 'memory:' + f.id, title: label(f.about) + ' • ' + f.key, file,
      text: f.text + (f.validUntil ? ' [replaced ' + f.validUntil + ']' : ''),
      links: [f.about, f.source, ...(f.replacedBy ? ['memory:' + f.replacedBy] : [])]
    }))
    const episodes: Item[] = this.episodes().map(e => ({
      address: 'memory:' + e.id, title: e.scope + ' ' + e.name, text: e.summary, file, links: e.sources
    }))
    const addresses = new Set(facts.map(f => f.address))
    const chats = sessions(this.home, this.warn)
    for (const chat of chats) chat.links = chat.links.filter(link => !link.startsWith('memory:') || addresses.has(link))
    this.index.sync([...map, ...chats, ...facts, ...episodes], rebuild)
  }

  recent(session: string, forPrompt = false) {
    const at = now(this.home)
    const forgotten = this.db.prepare("SELECT 1 FROM state WHERE name='forgotten:' || ?")
    const exists = this.db.prepare(`SELECT 1 FROM facts WHERE id=? AND id NOT IN (${rejected})`)
    const rejectedTurn = this.db.prepare(`SELECT 1 FROM suggestions WHERE turn=? AND status='rejected' AND fact IN (${rejected})`)
    const remaining = this.db.prepare(`SELECT text FROM facts WHERE turn=? AND id NOT IN (${rejected}) AND validUntil IS NULL`)
    const corrected = this.db.prepare(`SELECT 1 FROM mentions m JOIN facts f ON m.fact=f.id
      WHERE m.turn=? AND f.flow IS NOT NULL AND (f.replacedBy IS NOT NULL AND f.validUntil<=? OR
        (SELECT rowid FROM summaries WHERE turn=m.turn) < (SELECT rowid FROM summaries WHERE turn=f.turn))`)
    const recent: Turn[] = []
    for (const t of turns(this.home, session, this.warn).reverse()) {
      if (Date.parse(t.at) > Date.parse(at)) continue
      if (forPrompt && !forgotten.get(t.id) && rejectedTurn.get(t.id)) {
        const user = remaining.all(t.id).map(f => f.text).join(' ')
        if (user) recent.unshift({ ...t, user, answer: '' })
        if (recent.length === 6) break
        continue
      }
      // An answer may repeat any supplied fact, even without an explicit citation.
      if (forPrompt && (forgotten.get(t.id) || corrected.get(t.id, at) || t.links.some(link =>
        link.startsWith('memory:f') && !exists.get(link.slice('memory:'.length))))) continue
      recent.unshift(t)
      if (recent.length === 6) break
    }
    return recent.map(t => ({ id: t.id, at: t.at, day: localDay(t.at), user: t.user.slice(-1000),
      answer: t.notice?.startsWith(duplicateQuestion) || t.notice?.startsWith('Did ') ? t.notice : t.answer.slice(-1000) }))
  }

  // Only open questions use beforeText for structured fields. The
  // original fact remains linked for Forget even after a card edit.
  confirmations(session: string): Suggestion[] {
    return this.db.prepare(`SELECT * FROM suggestions WHERE source=? AND status IN ('unclear','repeat')
      ORDER BY rowid`).all('chat:' + session) as unknown as Suggestion[]
  }

  // The missing fields can come from the repeat itself or the member's
  // answer to a same/new question. Keep the original day, item and ID.
  private confirmRepeat(turn: Turn, prior: Fact, receipt: Receipt) {
    const unit = !prior.currency && statedCurrency(receipt)
    const name = prior.person && receipt.person && normalize(receipt.person).startsWith(normalize(prior.person) + ' ')
      ? receipt.person : undefined
    if (unit || name) {
      const day = localDay(prior.validFrom)
      let text = prior.text
      if (unit) {
        const body = text.replace(/^\d{4}-\d\d-\d\d:\s*/, '')
        text = day + ': ' + measureText({ ...prior, text: body, amount: prior.amount?.replace(/^-/, '') }, unit)
        prior.currency = unit
      }
      if (name) {
        const token = [...text.matchAll(/[\p{L}\p{N}]+/gu)].find(m => normalize(m[0]) === normalize(prior.person!))
        if (token && !quoted(text, name)) text = text.slice(0, token.index) + name + text.slice(token.index + token[0].length)
        prior.person = name
      }
      this.amendPayment(prior, { ...prior, text }, prior.validFrom)
    }
    counted(turn, prior)
  }

  private checkReceipt(turn: Turn, item: Observation, prior: Fact, ask: boolean) {
    const { person, amount, currency, flow, role, validFrom } = item
    const who = person ? (flow === 'expense' ? ' to ' : ' from ') + person : ''
    const unit = currency === prior.currency ? currency : statedCurrency(item)
    const question = duplicateQuestion + display(amount!, unit ?? '') + who + ' as before, or a new payment?'
    const snapshot = JSON.stringify({ amount, currency, person, flow, role, validFrom: midnight(validFrom || localDay(turn.at)) })
    if (ask && this.confirmations(turn.session).some(s => s.status === 'unclear' &&
        s.beforeText === snapshot && s.afterText === item.text)) return prior.id
    this.db.prepare(`INSERT INTO suggestions(id,fact,about,action,beforeText,afterText,reason,source,turn,correction,status)
      VALUES (?,?,?,'add',?,?,?,?,?,0,?)`).run(id('p'), prior.id, item.about, snapshot, item.text, question,
        'chat:' + turn.session, turn.id, ask ? 'unclear' : 'repeat')
    if (ask) notice(turn, question)
    else {
      this.reinforce(prior, item, turn.at)
      this.confirmRepeat(turn, prior, item)
    }
    return prior.id
  }

  private candidate(s: Suggestion): StoredReceipt {
    const fields = s.beforeText ? JSON.parse(s.beforeText) : this.db.prepare('SELECT * FROM facts WHERE id=?').get(s.fact)
    return { ...fields, kind: 'payment', text: s.afterText }
  }

  // Lookups also cover unanswered questions from other chats. Keep them
  // separate from the receipts so they can never enter a payment list.
  openPayments() {
    const rows = this.db.prepare("SELECT * FROM suggestions WHERE status='unclear'").all() as unknown as Suggestion[]
    return rows.map(s => this.candidate(s))
  }

  private separatePayment(s: Suggestion, turn?: Turn) {
    const next = id('f')
    const at = turn?.at ?? now(this.home)
    const source = turn?.id ?? s.turn
    const prior = this.candidate(s)
    const key = paymentKey(prior, localDay(prior.validFrom)) + ' ' + next
    this.insertFact(next, s.about, key, prior, s.source, source, at, prior.validFrom, null, 1)
    this.db.prepare(`UPDATE suggestions SET status='pending', beforeText='', afterText='', fact=?, turn=?, reason=?, mentioned=0 WHERE id=?`)
      .run(next, source, 'You confirmed a separate payment.', s.id)
    this.db.prepare('INSERT OR IGNORE INTO mentions SELECT turn,? FROM summaries WHERE turn IN (?,?)').run(next, s.turn, source)
    return next
  }

  private settle(turn: Turn, notes: Notes) {
    const choices = notes.confirmations
    if (!choices?.length) return
    const separateAnswer = !notes.facts.length || itemWords(turn.user, notes.facts.map(f => f.quote).join(' ')).length > 0
    let reminder = false
    for (const s of this.confirmations(turn.session)) {
      let choice = choices.find(c => c.id === s.id)?.decision
      if (!choice) continue
      // A provider can label the repeated receipt itself instead of
      // setting confirmation on the open question.
      const prior = this.candidate(s)
      const day = localDay(prior.validFrom)
      // When all the words belong to other facts, a "new" label has
      // no independent answer behind it. The receipt itself can still
      // be restated as new.
      if (choice === 'new' && !separateAnswer && !notes.facts.some(f =>
          f.intent !== 'repeat' && f.intent !== 'same' && sameReceipt(prior, f, day))) choice = 'unclear'
      if (choice === 'unclear' && s.status === 'unclear' && notes.facts.some(f =>
        f.intent === 'same' && (!f.replaces || f.replaces === s.fact) && f.person === prior.person &&
        f.currency === prior.currency && f.validFrom === day && sameReceipt(prior, f, day))) choice = 'same'
      if (choice === 'unclear') {
        if (s.status === 'repeat') this.db.prepare('DELETE FROM suggestions WHERE id=?').run(s.id)
        else if (!s.mentioned && notes.query?.operation !== 'income' && notes.query?.operation !== 'expense') {
          this.db.prepare('UPDATE suggestions SET mentioned=1 WHERE id=?').run(s.id)
          reminder = true
        }
        continue
      }
      const echo = notes.facts.findIndex(f => {
        if (f.kind !== 'payment' || f.action === 'remove' || f.when && f.validFrom !== day) return false
        // The confirmation may also label the very same transfer as a
        // settlement of its debt. Only the question can create that payment.
        if (choice === 'new' && s.status === 'unclear' && choices.length === 1 && notes.facts.length === 1 &&
            f.intent === 'new' && f.person && f.person === prior.person && f.validFrom === day &&
            f.amount === prior.amount && f.flow === prior.flow && f.currency === prior.currency &&
            f.replaces && this.db.prepare("SELECT 1 FROM facts WHERE id=? AND kind='unpaid' AND person=?").get(f.replaces, f.person)) return true
        return (f.replaces === s.fact || !f.replaces && f.person === prior.person) && sameReceipt(prior, f, day)
      })
      if (echo !== -1) notes.facts.splice(echo, 1)
      if (choice === 'new') {
        const next = this.separatePayment(s, turn)
        turn.links.push('memory:' + next, s.about)
      } else if (notes.facts.some(f => f.replaces === s.fact)) {
        this.db.prepare('DELETE FROM suggestions WHERE id=?').run(s.id)
      } else {
        this.db.prepare("UPDATE suggestions SET status='repeat' WHERE id=?").run(s.id)
        const active = this.facts().find(f => f.id === s.fact)
        if (active) {
          if (sameReceipt(active, prior, day)) this.confirmRepeat(turn, active, prior)
          else counted(turn, active)
        }
      }
    }
    if (reminder) notice(turn, "I haven't added it yet.")
  }

  recall(question: string, budget = 2000, related?: Related, recent: Pick<Turn, 'user' | 'answer'>[] = [], day?: string, snapshot?: Snapshot) {
    return recall(this, question, budget, related, recent, day, snapshot)
  }

  // A single, immutable log record contains both messages. Models cannot write files.
  remember(turn: Turn, notes: Notes, context: Context, snapshot?: Snapshot) {
    const map = this.mapPages()
    transaction(this.db, () => {
      const query = notes.query
      const lookup = !notes.paymentIssue && query && query.operation !== 'remember' && query.operation !== 'recall'
      const existing = lookup && !notes.facts.length && !notes.confirmations?.length ? this.snapshot(snapshot, map).versions : undefined
      this.db.prepare('INSERT INTO summaries VALUES (?,?,?,?)').run(turn.id, turn.session, turn.at, notes.summary)
      const mention = this.db.prepare('INSERT OR IGNORE INTO mentions SELECT ?,id FROM facts WHERE id=?')
      this.settle(turn, notes)
      for (const item of notes.facts) {
        const key = this.observe(turn, item, context, map, notes.facts)
        if (!turn.links.includes(item.about)) turn.links.push(item.about)
        if (key) mention.run(turn.id, key)
        else if (item.kind === 'payment' || item.kind === 'undated') notes.paymentIssue ??= 'target'
        else notes.missingFact = item.quote.slice(0, 100)
      }
      // Select payments after recording new facts in the same turn.
      // The member, the transcript and Forget must see the same inputs.
      if (lookup && !notes.paymentIssue) {
        const result = answerFromMemory(query, existing ?? this.evidence(map), turn.at, query.request ?? turn.user, currencyFor(this.facts()),
          query.operation === 'rate' ? this.pricePages(map, query.until || query.from) : [], this.openPayments())
        if (result && result.answer !== unknownPrice) {
          turn.answer = result.answer
          notes.usedFacts = result.ids
          turn.links = [...new Set([...turn.links, ...result.ids.map(ref => 'memory:' + ref)])]
        }
      }
      for (const ref of notes.usedFacts ?? []) {
        if (mention.run(turn.id, ref).changes) this.db.prepare('UPDATE facts SET lastUsed=? WHERE id=?').run(turn.at, ref)
      }
      const cards = this.suggestions()
      if (notes.paymentIssue === 'target' || cards.some(s => s.turn === turn.id && s.status === 'unclear')) {
        // Leave the uncertain clause out of summaries, not its siblings.
        this.db.prepare(`UPDATE summaries SET summary=coalesce((
          SELECT group_concat(text,' ') FROM facts WHERE turn=? AND validUntil IS NULL), '') WHERE turn=?`).run(turn.id, turn.id)
      }
      const pending = cards.filter(s => s.status === 'pending')
      if (!turn.notice && pending.length && pending.every(s => s.turn === turn.id && !s.mentioned)) {
        turn.notice = approvalNotice(pending)
        this.db.prepare("UPDATE suggestions SET mentioned=1 WHERE turn=? AND status='pending'").run(turn.id)
      }
      const uncertain = this.facts().find(f => f.turn === turn.id && f.kind === 'undated' &&
        !context.facts.some(old => old.kind === 'undated' && old.amount === f.amount &&
          old.currency === f.currency && old.flow === f.flow && old.person === f.person))
      if (notes.paymentIssue === 'details') turn.notice ??= 'Could you repeat the payment amount and date?'
      if (notes.paymentIssue === 'total') turn.notice ??= 'How much was it in total?'
      if (notes.paymentIssue === 'amount') turn.notice ??= 'How much was it?'
      if (notes.paymentIssue === 'target') turn.notice ??= 'Which payment did you mean?'
      if (uncertain) turn.notice ??= 'What day did that payment happen?'
      if (notes.missingFact) turn.notice ??= 'Could you repeat the detail about “' + notes.missingFact + '”?'
      append(this.home, turn)
    })
    this.refresh()
  }

  // Editing or correcting a pending payment keeps both IDs. A later
  // correction of an approved payment needs an undoable prior version.
  private amendPayment(prior: Fact, item: Receipt, start: string, turn?: Turn) {
    const key = this.availableKey([], prior.about, paymentKey(item, localDay(start)), prior.id)
    this.db.prepare(`UPDATE facts SET text=?,amount=?,currency=?,person=?,validFrom=?,key=?,turn=?,source=?
      WHERE id=?`).run(item.text, item.amount!, item.currency ?? null, item.person ?? null, start, key,
        turn?.id ?? prior.turn, turn ? 'chat:' + turn.session : prior.source, prior.id)
    if (turn) {
      this.db.prepare(`UPDATE suggestions SET source=?,turn=?,afterText='',correction=1 WHERE fact=? AND status='pending'`)
        .run('chat:' + turn.session, turn.id, prior.id)
      this.refreshSummaries(prior.id)
    }
  }

  private insertFact(next: string, about: string, key: string, item: Receipt & Pick<Fact, 'kind'>,
    source: string, turn: string, at: string, start: string, end: string | null, confidence: number) {
    this.db.prepare(`INSERT INTO facts(id,about,key,kind,text,source,turn,created,validFrom,validUntil,confidence,lastSeen,explicit,
      amount,currency,flow,person,role) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)`).run(next, about, key, item.kind, item.text,
        source, turn, at, start, end, confidence, at, item.amount ?? null, item.currency ?? null,
        item.flow ?? null, item.person ?? null, item.role ?? null)
  }

  private observe(turn: Turn, item: Observation, context: Context, map: Page[], items: Observation[]) {
    if (!quoted(turn.user, item.quote)) return
    const all = this.facts(true)
    const confirmed = item.kind === 'payment' && item.action === 'change' &&
      all.find(f => f.id === item.replaces && !f.validUntil && needsDirection(f) && context.facts.some(c => c.id === f.id))
    // A debt ID on an addition is a candidate until all its receipts
    // have been checked together. A stale debt never absorbs a receipt.
    if (item.kind === 'payment' && item.replaces) {
      const debt = all.find(f => f.id === item.replaces && f.kind === 'unpaid')
      if (debt) linkDebt(debt, items, all)
    }
    // A subject page can describe a client or service. File the receipt
    // itself on the member's unique Income page when one exists.
    if (item.kind === 'payment' && item.flow === 'income' && !item.amount?.startsWith('-') && (item.action === 'add' || confirmed)) {
      const income = map.filter(p => p.address.endsWith('/income'))
      if (income.length === 1) item.about = income[0]!.address
    }
    const about = mapPath(item.about)
    const at = turn.at
    const start = item.validFrom && item.validFrom !== localDay(at) ? midnight(item.validFrom) : at
    const end = item.validUntil ? midnight(item.validUntil) : null
    const payment = item.kind === 'payment' || item.kind === 'undated'
    const day = localDay(start)
    // Schedule changes require a matching Map statement and approval.
    // A guessed ID/key must never retire another rule on its own.
    const schedule = !payment && ['detail', 'preference', 'pattern'].includes(item.kind) &&
      item.action !== 'remove' && (hasSchedule(item.text) || item.action === 'change' && scheduled(item.oldLine))
    const selected = schedule && item.action === 'change' ? context.facts.find(f =>
      f.id === item.replaces && f.about === about && !f.flow)?.text || item.oldLine : ''
    const current = all.filter(f => f.about === about && (!f.validUntil || !payment && f.validUntil > start))
    const moved = item.kind === 'unpaid' && item.action === 'change' && about.endsWith('/income') &&
      all.find(f => f.kind === 'unpaid' && f.id === item.replaces && !f.validUntil && f.amount === item.amount &&
        f.about !== about && context.facts.some(c => c.id === f.id) &&
        !this.db.prepare("SELECT 1 FROM suggestions WHERE fact=? AND status='accepted'").get(f.id))
    let target = confirmed || moved || (!schedule ? current.find(f => f.id === item.replaces &&
      (context.facts.some(c => c.id === f.id) || payment && f.kind === 'unpaid' && f.person === item.person) &&
      ((!!f.flow || f.kind === 'payment' || f.kind === 'undated') === payment || payment && (f.kind === 'event' || f.kind === 'unpaid'))) : undefined)
    const change = !schedule && (item.action === 'change' || item.action === 'remove')
    const additional = item.action === 'add' && !target
    let key = target?.key ?? normalize(item.key)
    if (payment && change && !target || item.kind === 'undated' && item.intent === 'same') return
    if (payment) {
      if (item.kind === 'payment' && item.action !== 'remove') {
        item.text = day + ': ' + receiptDescription(item.text, day, at)
      }
      key = paymentKey(item, day)
      if (item.kind === 'undated' && !item.person) key += ' ' + normalize(item.key)
    }
    const same = current.find(f => f.key === key && f.kind === item.kind &&
      !(f.person && item.person && normalize(f.person) !== normalize(item.person)))
    if (item.kind === 'payment' && item.action !== 'remove') {
      let possible: Fact | undefined
      let repeat: Fact | undefined
      const completing = target && (target.kind === 'unpaid' || needsDirection(target))
      for (const f of target && !completing ? [target] : all) {
        const match = sameReceipt(f, item, day, f.turn === turn.id)
        if (completing && match) return this.checkReceipt(turn, item, f, true)
        if (!completing && change && f === target) {
          if (f.kind === 'payment' && item.intent === 'detail' && !match) return this.checkReceipt(turn, item, f, true)
          if (match === true || match && f.text === item.text && f.person === item.person && f.currency === item.currency)
            return this.checkReceipt(turn, item, f, false)
          break
        }
        if (!match) continue
        if (match !== 'other-day' && (item.intent === 'same' || item.intent === 'repeat')) {
          if (repeat) return // Two possible receipts and no unique pick.
          repeat = f
        } else if (match === true && !item.intent) return this.checkReceipt(turn, item, f, false)
        possible ??= f
      }
      if (repeat) return this.checkReceipt(turn, item, repeat, false)
      if (possible) return this.checkReceipt(turn, item, possible, true)
      if (item.intent === 'same' && target?.kind !== 'unpaid') return
      if (target?.kind === 'payment' && !change) { target = undefined; item.action = 'add' }
    }
    // Amounts help settle debts, but neither an equal amount nor a
    // shared property key identifies the same promise or its due date.
    const priced = item.kind !== 'unpaid' && item.amount
    const prior = target ??
      current.find(f => !payment && f.kind === item.kind && normalize(f.text) === normalize(item.text)) ??
      (item.kind !== 'payment' && (change || payment || priced && same?.kind === item.kind && same.amount) ? same : undefined)
    if (prior && !moved && !(payment && change) && (normalize(prior.text) === normalize(item.text) || payment && additional ||
        item.action === 'none' || priced && prior.amount === priced && (!prior.currency || prior.currency === item.currency))) {
      this.reinforce(prior, item, at)
      return prior.id
    }
    if (prior?.pending && prior.kind === 'payment' && item.kind === 'payment' && item.action === 'change') {
      this.amendPayment(prior, item, start, turn)
      return prior.id
    }
    const next = id('f')
    if (payment) {
      key = this.availableKey(current, about, key, next, prior?.id)
    } else if (!prior && current.some(f => f.key === key)) {
      key += ' ' + normalize(item.text)
    }
    const effective = start
    if (prior && !payment && effective < prior.validFrom) return

    // An undated intermediate correction has no proposal of its own.
    // Follow the chain back to the last actual Map proposal.
    let source = prior
    while (source?.kind === 'undated') source = all.find(f => f.replacedBy === source!.id)
    const previous = source && this.db.prepare(`SELECT action, status, beforeText, afterText FROM suggestions
      WHERE fact=? AND status IN ('accepted','pending') ORDER BY about=? DESC, status`).get(source.id, about)
    // A transfer correction changes one event, possibly to an earlier
    // date. Close the old version now, independent of the corrected day.
    if (prior) this.replace(prior.id, next, payment ? at : effective)
    const kind = payment && item.action === 'remove' ? 'ending' : item.kind
    this.insertFact(next, about, key, { ...item, kind }, 'chat:' + turn.session, turn.id, at, effective, end, item.confidence)

    if (needsDirection(item)) notice(turn, 'Did ' + item.person + ' pay you, or did you pay ' + item.person + '?')
    // Keep incidental events in the timeline without asking the member
    // to maintain a Map page for each observation.
    if (item.kind === 'undated' || item.action === 'none' || !schedule && !prior &&
        (item.kind === 'event' || item.kind === 'pattern' || item.kind === 'currency')) return next
    const page = map.find(p => p.address === about)
    const body = page?.text ?? ''
    const original = previous?.status === 'accepted' ? previous.afterText : previous?.beforeText
    // An unverified paragraph or compound sentence is never a safe replacement target.
    const simple = item.oldLine.length <= 240 && !/[,;|]/.test(item.oldLine)
    if (!payment && matchStatement(body, [item.text])) return next
    if (schedule) {
      const simpleLine = item.action === 'change' ? changedTime(body, item.quote, item.text, selected, item.validFrom) : undefined
      // A scheduled transition is one approved line representing two
      // facts. Before it takes effect the provider sees the earlier ID.
      const picked = selected && all.find(f => f.id === item.replaces && f.text === selected && !f.flow && f.about === about)
      const plan = picked && (all.find(f => f.id === picked.replacedBy && f.validFrom > at) ?? picked)
      const approved = plan && selectedTime(selected, item.quote, item.text, item.validFrom) &&
        this.db.prepare("SELECT afterText FROM suggestions WHERE fact=? AND about=? AND status='accepted'").get(plan.id, about)
      const transition = approved && approved.afterText !== plan.text && matchStatement(body, [approved.afterText])
      const before = simpleLine || transition || undefined
      // The selected fact may have been kept only in memory. Show its
      // original value on the card and retire it only upon approval.
      const priorRule = before || (selected && selectedTime(selected, item.quote, item.text, item.validFrom) &&
        current.some(f => f.id === item.replaces && f.text === selected) ? selected : '')
      const dated = (old: string) => old && effective > at
        ? datedLine(old === transition && plan ? all.find(f => f.replacedBy === plan.id && f.validUntil === effective)?.text ?? selected : old,
          item.text, effective) : undefined
      this.propose(next, before ? 'change' : 'add', priorRule, item.reason, false, dated(priorRule))
      // A routine can be written on both a subject page and a schedule.
      // Each Map edit requires its own exact line and its own approval.
      if (priorRule) for (const other of map) {
        if (other.address === about) continue
        const source = selected && sameRule(priorRule, selected) ? selected : priorRule
        const duplicate = ruleOnPage(other.text, source, label(about))
        if (duplicate) this.propose(next, 'change', duplicate, item.reason, false, dated(duplicate), other.address)
      }
      return next
    }
    const mapOnly = !prior && !current.some(f => f.key === normalize(item.key))
    const protectedLine = !payment && all.some(f => f.flow && f.about === about &&
      matchStatement(f.text, [item.oldLine]))
    const offer = !prior && (change || effective > at) && item.kind === 'rate' && !protectedLine && priceChange(body, item, effective > at)
    if (offer) {
      item.text = offer.text
      item.currency = offer.currency
      this.db.prepare('UPDATE facts SET text=?,currency=? WHERE id=?').run(item.text, item.currency ?? null, next)
    }
    const holder = prior?.kind === 'person' && item.kind === 'person' && prior.id === item.replaces &&
      locate(body, prior.text)?.source
    const agreed = payment && original && locate(body, String(original)) ? String(original) : ''
    const old = payment && !prior ? undefined : agreed || holder || (offer && offer.before) ||
      (matchStatement(body, [original, prior?.text, simple && !protectedLine ? item.oldLine : '']) ??
      (mapOnly && (additional || item.action === 'change') && !item.oldLine && item.kind !== 'event'
        ? changedDay(body, item.text) : undefined))
    if (item.action === 'remove' && !old) return next
    const reason = item.reason.trim() || 'The member gave an updated detail.'
    const earlier = prior ? measureText(prior, item.currency ?? '') : item.kind === 'rate' && old
    const dated = earlier && effective > at && item.action !== 'remove'
      ? datedLine(earlier, measureText(item, item.currency ?? ''), effective) : undefined
    if (change || (mapOnly && additional && old) ||
        (prior && (old || item.replaces || previous?.status === 'accepted' || previous?.action === 'change'))) {
      // A pending addition was never written, even if the page already has other notes.
      const waitingAdd = previous?.status === 'pending' && previous.action === 'add'
      if (!old) {
        const explanation = page && prior?.kind !== 'event' && !waitingAdd && (item.oldLine.trim() || original)
          ? 'No unique line to replace. This adds a separate note and leaves the existing text intact.' : reason
        this.propose(next, 'add', '', explanation, true, dated)
      } else {
        this.propose(next, item.action === 'remove' ? 'remove' : 'change', old, reason, true, dated)
      }
    } else if (item.action === 'add' || (previous?.status === 'pending' && previous.action === 'add')) {
      this.propose(next, 'add', '', reason, false)
    }
    return next
  }

  // Two items may share the same party, amount and day. Check the
  // persisted key too, since an older approval may override its day on read.
  private availableKey(current: Fact[], about: string, key: string, id: string, replacing = id) {
    const occupied = this.db.prepare('SELECT 1 FROM facts WHERE about=? AND key=? AND validUntil IS NULL AND id<>?')
    const collision = current.some(f => f.about === about && f.key === key && f.id !== replacing)
    return collision || occupied.get(about, key, replacing) ? key + ' ' + id : key
  }

  private reinforce(prior: Fact, item: Observation, at: string) {
    this.db.prepare(`UPDATE facts SET confidence=max(confidence,?), explicit=1,
      days=days+?, lastSeen=max(lastSeen,?) WHERE id=?`)
      .run(item.confidence, Number(localDay(prior.lastSeen) < localDay(at)), at, prior.id)
  }

  private replace(old: string, next: string, at: string) {
    this.db.prepare('UPDATE facts SET validUntil=?, replacedBy=?, profile=0 WHERE id=?').run(at, next, old)
    this.db.prepare("UPDATE suggestions SET status='superseded' WHERE fact=? AND status='pending'").run(old)
  }

  private propose(fact: string, action: Action, before: string, reason: string, correction: boolean, dated?: string, page?: string) {
    this.db.prepare(`INSERT INTO suggestions(id,fact,about,action,beforeText,afterText,reason,source,turn,correction)
      SELECT ?,id,coalesce(?,about),?,?,CASE WHEN ?='remove' OR kind='payment' THEN '' ELSE coalesce(?,text) END,?,source,turn,? FROM facts WHERE id=?`)
      .run(id('p'), page ?? null, action, before, action, dated ?? null, reason, Number(correction), fact)
  }

  private retireRejected(id: string) {
    this.db.prepare('UPDATE facts SET validUntil=validFrom, profile=0 WHERE id=?').run(id)
    // Skip superseded proposals, but restore the nearest version kept
    // without a Map proposal just as we would an approved one.
    const previous = this.db.prepare(`WITH RECURSIVE prior(id) AS (
      SELECT id FROM facts WHERE replacedBy=?
      UNION SELECT f.id FROM facts f JOIN prior ON f.replacedBy=prior.id
    ) SELECT f.* FROM prior JOIN facts f USING(id)
      WHERE EXISTS (SELECT 1 FROM suggestions WHERE fact=f.id AND status='accepted')
         OR NOT EXISTS (SELECT 1 FROM suggestions WHERE fact=f.id AND status NOT IN ('repeat','unclear'))
      ORDER BY f.rowid DESC LIMIT 1`).get(id)
    if (previous) {
      this.db.prepare(`UPDATE facts SET validUntil=NULL,replacedBy=NULL WHERE id=? AND NOT EXISTS
        (SELECT 1 FROM facts WHERE about=? AND key=? AND validUntil IS NULL)`).run(previous.id!, previous.about!, previous.key!)
    }
    this.refreshSummaries(id)
  }

  // Keep the transcript immutable. Don't feed a stale answer or a
  // superseded quote back to the model after an edit or rejection.
  private refreshSummaries(id: string) {
    this.db.prepare(`UPDATE summaries SET summary=coalesce((
      SELECT group_concat(text,' ') FROM facts f WHERE f.turn=summaries.turn
      AND f.validUntil IS NULL AND f.id NOT IN (${rejected})), '')
      WHERE turn IN (SELECT turn FROM mentions WHERE fact=?)`).run(id)
  }

  decide(key: string, decision: 'accept' | 'reject', edited?: string) {
    return this.decideCard(key, decision, edited).about
  }

  decideCard(key: string, decision: 'accept' | 'reject', edited?: string) {
    const change = transaction(this.db, () => {
      const [s] = this.cards(key)
      if (!s) throw new Error('No pending suggestion with that ID.')
      if (s.status === 'unclear') {
        if (decision === 'reject') {
          this.db.prepare('DELETE FROM suggestions WHERE id=?').run(s.id)
          return s
        }
        s.fact = this.separatePayment(s)
      }
      if (decision === 'reject') {
        this.db.prepare("UPDATE suggestions SET status='rejected' WHERE id=?").run(key)
        if (this.db.prepare(`SELECT 1 WHERE ? IN (${rejected})`).get(s.fact)) this.retireRejected(s.fact)
        return s
      }
      const page = readPage(this.home, s.about)
      const old = page?.text ?? ''
      // A member can paste the CLI's entire display line into an edit.
      // Remove only this card's own label before validating the payload.
      const prefix = 'add to ' + label(s.about) + ': '
      const line = edited?.trim() ?? s.afterText
      const chosen = s.action === 'add' && line.startsWith(prefix) ? line.slice(prefix.length).trim() : line
      // The note belongs to the approval card. Keep the approved ISO
      // code, including any edit, on both the Map and the receipt.
      const fact = this.db.prepare('SELECT * FROM facts WHERE id=?').get(s.fact) as unknown as Fact
      const usual = fact.kind === 'payment' && fact.currency && s.afterText.includes(fact.currency + usualCurrencyNote)
      const after = usual ? chosen.replace(usualCurrencyNote, '') : chosen
      if ((!after && s.action !== 'remove') || /[\r\n]/.test(after)) throw new Error('Use one nonempty line.')
      let text: string
      if (s.action === 'add') {
        text = lines(old).includes(after) ? old : old + (old && !old.endsWith('\n') ? '\n' : '') + after + '\n'
      } else {
        if (!s.beforeText) throw new Error('No matching line. Review the page and edit it by hand.')
        text = substitute(old, s.beforeText, after)
      }
      if (!s.correction && scheduled(s.beforeText)) {
        const rules = this.facts().filter(f => f.about === fact.about && f.id !== s.fact && !f.flow && scheduled(f.text))
        const approved = this.db.prepare(`SELECT fact FROM suggestions WHERE about=? AND afterText=?
          AND status='accepted' ORDER BY rowid DESC LIMIT 1`).get(s.about, s.beforeText)
        const plan = approved && this.facts(true).find(f => f.id === approved.fact && !f.flow && !f.replacedBy)
        const exact = plan ? [plan] : rules.filter(f => matchStatement(s.beforeText, [f.text]))
        const prior = exact.length ? exact : rules.filter(f => sameRule(s.beforeText, f.text))
        const at = now(this.home)
        if (prior.length === 1) {
          const until = fact.validFrom > at ? fact.validFrom : at
          const old = prior[0]!
          this.replace(old.id, s.fact, until)
          if (old.validFrom > at && until <= old.validFrom) {
            this.db.prepare('UPDATE facts SET validUntil=?, replacedBy=? WHERE replacedBy=?').run(until, s.fact, old.id)
          }
        }
      }
      if (usual && after === s.afterText.replace(usualCurrencyNote, '')) {
        this.db.prepare('UPDATE facts SET text=? WHERE id=?').run(after, fact.id)
      } else if (after && after !== s.afterText && fact.kind === 'payment') {
        const dates = after.match(/\b\d{4}-\d\d-\d\d\b/g) ?? []
        const day = dates[0] ?? localDay(fact.validFrom)
        if (!validDay(day) || dates.length > 1 && !after.startsWith(day)) {
          throw new Error('Start the payment line with one valid date (YYYY-MM-DD).')
        }
        const person = fact.person && quoted(after, fact.person) ? fact.person : null
        const corrected = { ...fact, ...editedAmount(fact, after), text: after, person }
        const current = this.facts()
        if (current.some(f => f.id !== fact.id && sameReceipt(f, corrected, day) === true)) {
          throw new Error('That payment already exists on this day. Check the payment before accepting.')
        }
        this.amendPayment(fact, corrected, localDay(fact.validFrom) === day ? fact.validFrom : midnight(day))
      } else if (after && after !== s.afterText) {
        const keep = fact.kind === 'rate' && sameAmount(fact, after)
        const preserveParty = fact.kind === 'unpaid' && fact.person && quoted(after, fact.person)
        const reset = keep ? '' : ', amount=NULL, currency=NULL, flow=NULL, role=NULL' + (preserveParty ? '' : ', person=NULL')
        this.db.prepare('UPDATE facts SET text=?' + reset + ' WHERE id=?').run(after, s.fact)
        if (keep && !fact.currency) {
          const codes = currencies(after)
          if (codes.length === 1) this.db.prepare('UPDATE facts SET currency=? WHERE id=?').run(codes[0]!, s.fact)
        }
      }
      const before = s.action === 'add' ? text === old ? after : '' : s.beforeText
      this.db.prepare("UPDATE suggestions SET status='accepted', afterText=?, beforeText=? WHERE id=?").run(s.action === 'change' ? rendered(before, after) : after, before, key)
      writePage(this.home, s.about, text)
      return s
    })
    traceDecision(this.home, key, decision, edited !== undefined)
    this.refresh()
    return { about: change.about, fact: change.fact }
  }

  forget(key: string) {
    const result = ['Fact forgotten.']
    transaction(this.db, () => {
      const fact = this.db.prepare('SELECT id,turn,amount FROM facts WHERE id=?').get(key)
      if (!fact) throw new Error('Unknown fact.')
      // Only remove the exact text written by this approval. Hand edits,
      // ambiguous copies and content predating an addition belong to the member.
      const cards = this.db.prepare("SELECT * FROM suggestions WHERE fact=? AND status='accepted' AND afterText<>''")
        .all(key) as unknown as Suggestion[]
      for (const card of cards) {
        const page = readPage(this.home, card.about)
        if (!page) continue
        const part = locate(page.text, card.afterText)
        if (part && card.beforeText !== card.afterText && (card.action === 'change' || !card.beforeText && part.line === card.afterText)) {
          writePage(this.home, card.about, substitute(page.text, card.afterText, ''))
          result.push('Also removed from ' + label(card.about) + '.')
        } else result.push('Kept your Map text on ' + label(card.about) + '.')
      }
      forgetTrace(this, key, String(fact.turn), String(fact.amount ?? '').replace(/^-/, ''))
      this.db.prepare("INSERT OR IGNORE INTO state(name,value) VALUES ('forgotten:' || ?, '1')").run(key)
      // Keep the original transcript visible to the member. Never feed these turns back to a model.
      this.db.prepare(`INSERT OR IGNORE INTO state(name,value)
        SELECT 'forgotten:' || turn, '1' FROM mentions WHERE fact=?`).run(key)
      this.db.prepare('DELETE FROM summaries WHERE turn IN (SELECT turn FROM mentions WHERE fact=?)').run(key)
      this.db.prepare('DELETE FROM facts WHERE id=?').run(key)
      this.db.prepare('UPDATE facts SET replacedBy=NULL WHERE replacedBy=?').run(key)
    })
    this.refresh()
    return result.join(' ') + ' Original chats are unchanged.'
  }

  reflect(map = this.mapPages()) {
    const at = now(this.home)
    transaction(this.db, () => {
      const seen = new Map<string, Fact>()
      this.db.exec('UPDATE facts SET profile=0 WHERE profile=1')
      let count = 0
      for (const f of this.facts()) {
        if (f.kind === 'payment' || f.kind === 'undated') continue
        const key = f.about + '\n' + normalize(f.text)
        const later = seen.get(key)
        if (later) {
          this.replace(f.id, later.id, later.validFrom)
          continue
        }
        seen.set(key, f)
        if (f.days < 2 || f.confidence < 0.8 || localDay(f.lastSeen) < localDay(at, -60) || !['preference', 'pattern'].includes(f.kind)) continue
        if (count++ < 6) this.db.prepare('UPDATE facts SET profile=1 WHERE id=?').run(f.id)
        if (!this.db.prepare('SELECT 1 FROM suggestions WHERE fact=?').get(f.id)
            && !lines(map.find(p => p.address === f.about)?.text ?? '').includes(f.text)) {
          this.propose(f.id, 'add', '', 'Repeated on ' + f.days + ' different days.', false)
        }
      }
      this.db.prepare("INSERT OR REPLACE INTO state VALUES ('night', ?)").run(localDay(at))
    })
  }
}
