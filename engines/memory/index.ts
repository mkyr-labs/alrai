import type { DatabaseSync } from 'node:sqlite'
import { Lookup, database, id, label, localDay, mapPath, now, pages, readPage, transaction, writePage, type Item, type Page, type Related } from '@alrai/kit'
import { append, sessions, turns, type Turn } from './sessions.ts'
import { openSchema } from './schema.ts'
import { recall } from './recall.ts'
import { changedDay, matchStatement, substitute } from './statements.ts'
import { datedLine, midnight } from './dates.ts'
import { calculation, currencyFor, measureText, paymentWindow, sameAmount } from './money.ts'
import { quoted } from './details.ts'
import type { Action, Context, Episode, Fact, Notes, Observation, Suggestion } from './types.ts'

export type * from './types.ts'
export type { Turn }
export { turns, sessions } from './sessions.ts'
export { ground, quoted } from './details.ts'
export { calculation, currencies, currencyFor, itemized } from './money.ts'
export { period, dayReply } from './dates.ts'

const file = 'memory/memory.sqlite'
const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')
const lines = (text: string) => text.split(/\r?\n/)
const waiting = 'Waiting for your OK: '
// Rejecting a Map edit never reverses a transfer or its correction.
const rejected = `SELECT fact FROM suggestions JOIN facts ON facts.id=suggestions.fact
  WHERE status='rejected' AND kind NOT IN ('payment','undated')`
// A mixed message can contain both a dismissed detail and a real payment.
// In that case show just the remaining facts, never the unfiltered exchange.
const summaries = `SELECT s.turn, s.at, s.session,
  CASE WHEN EXISTS (SELECT 1 FROM mentions WHERE turn=s.turn AND fact IN (${rejected}))
    THEN (SELECT group_concat(text, ' ') FROM facts WHERE turn=s.turn AND id NOT IN (${rejected}))
    ELSE s.summary END AS summary FROM summaries s`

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

  constructor(home: string) {
    this.home = home
    this.db = database(home, file)
    openSchema(this.db)
    this.index = new Lookup(home)
    this.refresh()
  }

  close() {
    this.db.close()
    this.index.close()
  }

  facts(history = false): Fact[] {
    const at = now(this.home)
    const rows = this.db.prepare(`SELECT * FROM facts WHERE id NOT IN (${rejected}) ` + (history ? '' :
      'AND validFrom <= ? AND (validUntil IS NULL OR validUntil > ?) ') + 'ORDER BY created DESC, rowid DESC')
    return rows.all(...(history ? [] : [at, at])) as unknown as Fact[]
  }

  visibleFacts() { return this.facts(true) }

  // A hand edit ends the previous approval or correction as evidence.
  // Removing the whole Map must not erase the independent memory.
  evidence(pages: Page[]) {
    const changes = this.db.prepare("SELECT * FROM suggestions WHERE status IN ('accepted','pending')").all()
    const facts = this.facts(true)
    const stale = new Set(changes.filter(s => {
      const page = pages.find(p => p.address === s.about)
      const line = String(s.status === 'accepted' ? s.afterText : s.beforeText)
      if (!page || !line || matchStatement(page.text, [line]) || lines(page.text).includes(line)) return false
      const fact = facts.find(f => f.id === s.fact)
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
    return facts.filter(f => f.replacedBy || !stale.has(f.id))
  }

  suggestions(): Suggestion[] {
    return this.db.prepare("SELECT * FROM suggestions WHERE status='pending' ORDER BY rowid").all() as unknown as Suggestion[]
  }

  // Keep the original transcript intact. Only outstanding proposals
  // should still ask for approval when the conversation is displayed.
  visibleTurns(session: string, pending = this.suggestions()) {
    const history = turns(this.home, session, this.warn)
    for (const turn of history) {
      if (typeof turn.notice === 'string' && turn.notice.startsWith(waiting)) {
        turn.notice = approvalNotice(pending.filter(s => s.turn === turn.id))
      }
    }
    return history
  }

  approval(fact: string) {
    const row = this.db.prepare("SELECT status,about,afterText FROM suggestions WHERE fact=? ORDER BY rowid DESC").get(fact)
    if (row?.status === 'pending') return waiting + label(String(row.about)) + '.'
    const page = row && readPage(this.home, String(row.about))
    if (page && row?.status === 'accepted' && row.afterText &&
        this.evidence([page]).some(f => f.id === fact && !f.replacedBy)) {
      return 'Saved to ' + label(String(row.about)) + '.'
    }
    return 'I can’t confirm that on your Map.'
  }

  private currentSummaries() {
    return this.db.prepare(`${summaries} WHERE NOT EXISTS (
      SELECT 1 FROM mentions m JOIN facts f ON m.fact=f.id WHERE m.turn=s.turn AND f.validUntil <= ?
      AND f.id NOT IN (${rejected})
    ) ORDER BY at DESC,rowid DESC`).all(now(this.home))
  }

  episodes(current = false): Episode[] {
    const groups = new Map<string, Episode>()
    const rows = current ? this.currentSummaries() : this.db.prepare(
      `${summaries} ORDER BY at DESC,rowid DESC`).all()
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
    const exists = this.db.prepare('SELECT 1 FROM facts WHERE id=?')
    const dismissed = new Set(this.db.prepare(rejected).all().map(row => 'memory:' + row.fact))
    const filtered = this.db.prepare(`${summaries} WHERE s.turn=? AND EXISTS (
      SELECT 1 FROM mentions WHERE turn=s.turn AND fact IN (${rejected}))`)
    const recent: Turn[] = []
    for (const t of turns(this.home, session, this.warn).reverse()) {
      if (Date.parse(t.at) > Date.parse(at)) continue
      // An answer may repeat any supplied fact, even without an explicit citation.
      if (forPrompt && (forgotten.get(t.id) || t.links.some(link =>
        link.startsWith('memory:f') && !exists.get(link.slice('memory:'.length))))) continue
      const safe = forPrompt && dismissed.size ? filtered.get(t.id) : undefined
      if (safe && !safe.summary) continue
      if (safe) recent.unshift({ ...t, user: String(safe.summary), answer: '' })
      else if (forPrompt && t.links.some(link => dismissed.has(link))) recent.unshift({ ...t, answer: '' })
      else recent.unshift(t)
      if (recent.length === 6) break
    }
    return recent.map(t => ({ id: t.id, at: t.at, day: localDay(t.at), user: t.user.slice(-1000), answer: t.answer.slice(-1000) }))
  }

  recall(question: string, budget = 2000, related?: Related, recent: Pick<Turn, 'user' | 'answer'>[] = [], day?: string) {
    return recall(this, question, budget, related, recent, day)
  }

  // A single, immutable log record contains both messages. Models cannot write files.
  remember(turn: Turn, notes: Notes, context: Context) {
    const map = this.mapPages()
    transaction(this.db, () => {
      this.db.prepare('INSERT INTO summaries VALUES (?,?,?,?)').run(turn.id, turn.session, turn.at, notes.summary)
      const mention = this.db.prepare('INSERT OR IGNORE INTO mentions SELECT ?,id FROM facts WHERE id=?')
      const query = notes.query
      const reviewed = new Set(context.facts.map(f => f.id))
      for (const item of notes.facts) {
        const key = this.observe(turn, item, context, map)
        if (key === 'overlap') notes.paymentIssue = 'overlap'
        else if (key) {
          mention.run(turn.id, key)
          reviewed.add(key)
          if (query?.scope === 'topic' && item.matchesTopic) query.matches?.push(key)
        }
        else if (item.kind === 'payment' || item.kind === 'undated') notes.paymentIssue ??= 'target'
      }
      // Compute after observation, in the same transaction as the turn.
      // The member, the transcript and Forget must see the same inputs.
      if (!notes.paymentIssue && query && query.operation !== 'remember' && query.operation !== 'recall') {
        const result = calculation(query, this.evidence(map), turn.at, query.request ?? turn.user, currencyFor(this.facts()), reviewed)
        if (result) {
          turn.answer = result.answer
          notes.usedFacts = result.ids
          turn.links = [...new Set([...turn.links, ...result.ids.map(ref => 'memory:' + ref)])]
        }
      }
      for (const ref of notes.usedFacts ?? []) {
        if (mention.run(turn.id, ref).changes) this.db.prepare('UPDATE facts SET lastUsed=? WHERE id=?').run(turn.at, ref)
      }
      const created = this.suggestions().filter(s => s.turn === turn.id)
      if (created.length) {
        turn.notice = approvalNotice(created)
        this.db.prepare('UPDATE suggestions SET mentioned=1 WHERE turn=?').run(turn.id)
      }
      const uncertain = this.facts().find(f => f.turn === turn.id && f.kind === 'undated' &&
        !context.facts.some(old => old.kind === 'undated' && old.amount === f.amount &&
          old.currency === f.currency && old.flow === f.flow && old.person === f.person))
      if (uncertain) turn.notice = 'What day did that payment happen?'
      if (notes.paymentIssue === 'target') turn.notice = 'Which payment did you mean?'
      if (notes.paymentIssue === 'details') turn.notice = 'Could you repeat the payment amount and date?'
      if (notes.paymentIssue === 'overlap') turn.notice = 'Those sales overlap an earlier entry. How much is additional?'
      append(this.home, turn)
    })
    this.refresh()
  }

  private observe(turn: Turn, item: Observation, context: Context, map: Page[]) {
    const about = mapPath(item.about)
    if (!quoted(turn.user, item.quote)) return
    const at = turn.at
    const month = item.validFrom?.length === 7 ? item.validFrom : undefined
    const start = month ? midnight(month + '-01') : item.validFrom && item.validFrom !== localDay(at) ? midnight(item.validFrom) : at
    const end = item.validUntil ? midnight(item.validUntil) : null
    const all = this.facts(true)
    const payment = item.kind === 'payment' || item.kind === 'undated'
    const current = all.filter(f => f.about === about && (!f.validUntil || !payment && f.validUntil > start))
    const target = current.find(f => f.id === item.replaces && context.facts.some(c => c.id === f.id) &&
      (f.kind === 'payment' || f.kind === 'undated') === payment)
    const change = item.action === 'change' || item.action === 'remove'
    const additional = item.action === 'add' && !target
    let key = target?.key ?? normalize(item.key)
    if (payment && change && !target) return
    if (payment) {
      // A receipt and a price can share a subject, currency and amount.
      // Repeated reports of the same event reinforce its own entry.
      const identity = item.quantity ? 'units ' + item.quantity + ' ' + normalize(item.person ?? '') : normalize(item.person || item.key)
      key = [item.flow, month ?? localDay(start), item.currency, item.amount, identity.trim()].join(' ')
      if (item.quantity && item.amount && item.kind === 'payment' && !target) {
        const from = localDay(start)
        const until = month ? paymentWindow({ key, validFrom: start, created: at }).until : from
        for (const f of current) {
          if (f.kind !== 'payment' || f.flow !== item.flow || f.currency !== item.currency || !f.amount ||
              f.key === key || (f.person && item.person && normalize(f.person) !== normalize(item.person))) continue
          const count = f.key.match(/^\S+ \S+ \S* \S+ units (\d+)/)?.[1] ?? f.text.match(/ — (\d+) × /)?.[1]
          if (!count || BigInt(f.amount) * BigInt(item.quantity) !== BigInt(item.amount) * BigInt(count)) continue
          const prior = paymentWindow(f)
          if (from === prior.from && month === prior.month && f.amount === item.amount) return f.id
          if ((month || prior.month) && from <= prior.until && prior.from <= until) return 'overlap'
        }
      }
    }
    const same = current.find(f => f.key === key && f.kind === item.kind &&
      !(f.person && item.person && normalize(f.person) !== normalize(item.person)))
    const receipt = item.kind === 'payment' && !target ? all.find(f => f.kind === 'payment' && !f.validUntil &&
      f.flow === item.flow && f.amount === item.amount && localDay(f.validFrom) === localDay(start) &&
      f.currency === item.currency && f.person && item.person && normalize(f.person) === normalize(item.person)) : undefined
    const prior = target ?? receipt ?? current.find(f => !payment && f.kind === item.kind && normalize(f.text) === normalize(item.text)) ??
      (change || payment || same?.kind === item.kind && same.amount && item.amount ? same : undefined)
    if (prior && !(payment && change) && (normalize(prior.text) === normalize(item.text) || payment && additional ||
        item.action === 'none' || prior.amount && prior.amount === item.amount && (!prior.currency || prior.currency === item.currency))) {
      this.db.prepare(`UPDATE facts SET confidence=max(confidence,?), explicit=1,
        days=days+?, lastSeen=max(lastSeen,?) WHERE id=?`)
        .run(item.confidence, Number(localDay(prior.lastSeen) < localDay(at)), at, prior.id)
      return prior.id
    }
    if ((!prior || payment) && current.some(f => f.key === key && f.id !== prior?.id)) {
      key += ' ' + (prior?.id ?? normalize(item.text))
    }
    const effective = start
    if (prior && !payment && effective < prior.validFrom) return

    const previous = prior && this.db.prepare(`SELECT action, status, beforeText, afterText FROM suggestions
      WHERE fact=? AND status IN ('accepted','pending')`).get(prior.id)
    const next = id('f')
    // A transfer correction changes one event, possibly to an earlier
    // date. Close the old version now, independent of the corrected day.
    if (prior) this.replace(prior.id, next, payment ? at : effective)
    // Older homes may have an open, rejected row with this key. Keep
    // its decision history without blocking a new explicit statement.
    this.db.prepare(`UPDATE facts SET validUntil=validFrom WHERE about=? AND key=?
      AND validUntil IS NULL AND id IN (${rejected})`).run(about, key)
    const kind = payment && item.action === 'remove' ? 'ending' : item.kind
    this.db.prepare(`INSERT INTO facts(id,about,key,kind,text,source,turn,created,validFrom,validUntil,confidence,lastSeen,explicit,
      amount,currency,flow,person,role) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)`).run(next, about, key, kind, item.text, 'chat:' + turn.session,
        turn.id, at, effective, end, item.confidence, at,
        item.amount ?? null, item.currency ?? null, item.flow ?? null, item.person ?? null, item.role ?? null)

    if (item.kind === 'undated') return next
    const page = map.find(p => p.address === about)
    const body = page?.text ?? ''
    const original = previous?.status === 'accepted' ? previous.afterText : previous?.beforeText
    // An unverified paragraph or compound sentence is never a safe replacement target.
    const simple = item.oldLine.length <= 240 && !/[,;|]/.test(item.oldLine)
    if (matchStatement(body, [item.text])) return next
    const mapOnly = !prior && !current.some(f => f.key === normalize(item.key))
    const old = matchStatement(body, [original, prior?.text, simple ? item.oldLine : '']) ??
      (mapOnly && (additional || item.action === 'change') && !item.oldLine && item.kind !== 'event'
        ? changedDay(body, item.text) : undefined)
    if (item.action === 'remove' && !old) return next
    const reason = item.reason.trim() || 'The member gave an updated detail.'
    const dated = prior && effective > at && item.action !== 'remove'
      ? datedLine(measureText(prior, item.currency ?? ''), measureText(item, item.currency ?? ''), effective) : undefined
    if (change || (mapOnly && additional && old) ||
        (prior && (old || item.replaces || previous?.status === 'accepted' || previous?.action === 'change'))) {
      // A pending addition was never written, even if the page already has other notes.
      const waitingAdd = previous?.status === 'pending' && previous.action === 'add'
      if (!old) {
        const explanation = page && !waitingAdd && (item.oldLine.trim() || original)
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

  private replace(old: string, next: string, at: string) {
    this.db.prepare('UPDATE facts SET validUntil=?, replacedBy=?, profile=0 WHERE id=?').run(at, next, old)
    this.db.prepare("UPDATE suggestions SET status='superseded' WHERE fact=? AND status='pending'").run(old)
  }

  private propose(fact: string, action: Action, before: string, reason: string, correction: boolean, dated?: string) {
    this.db.prepare(`INSERT INTO suggestions(id,fact,about,action,beforeText,afterText,reason,source,turn,correction)
      SELECT ?,id,about,?,?,CASE WHEN ?='remove' THEN '' ELSE coalesce(?,text) END,?,source,turn,? FROM facts WHERE id=?`)
      .run(id('p'), action, before, action, dated ?? null, reason, Number(correction), fact)
  }

  decide(key: string, decision: 'accept' | 'reject', edited?: string) {
    const change = transaction(this.db, () => {
      const s = this.suggestions().find(v => v.id === key)
      if (!s) throw new Error('No pending suggestion with that ID.')
      if (decision === 'reject') {
        this.db.prepare("UPDATE suggestions SET status='rejected' WHERE id=?").run(key)
        if (this.db.prepare("SELECT 1 FROM facts WHERE id=? AND kind IN ('payment','undated')").get(s.fact)) return s
        this.db.prepare('UPDATE facts SET validUntil=validFrom WHERE id=?').run(s.fact)
        // A retraction remains effective even if its Map edit is dismissed.
        this.db.prepare(`UPDATE facts SET validUntil=NULL,replacedBy=NULL WHERE replacedBy=?
          AND kind NOT IN ('payment','undated') AND id IN (SELECT fact FROM suggestions WHERE status='accepted')`).run(s.fact)
        return s
      }
      const page = readPage(this.home, s.about)
      const old = page?.text ?? ''
      const after = edited?.trim() ?? s.afterText
      if ((!after && s.action !== 'remove') || /[\r\n]/.test(after)) throw new Error('Use one nonempty line.')
      let text: string
      if (s.action === 'add') {
        text = lines(old).includes(after) ? old : old + (old && !old.endsWith('\n') ? '\n' : '') + after + '\n'
      } else {
        if (!s.beforeText) throw new Error('No matching line. Review the page and edit it by hand.')
        text = substitute(old, s.beforeText, after)
      }
      writePage(this.home, s.about, text)
      if (edited !== undefined && after) {
        const fact = this.facts(true).find(f => f.id === s.fact)!
        const keep = (fact.kind === 'payment' || fact.kind === 'rate') && sameAmount(fact, after)
        const reset = keep ? '' : ', amount=NULL, currency=NULL, flow=NULL, person=NULL, role=NULL'
        this.db.prepare('UPDATE facts SET text=?' + reset + ' WHERE id=?').run(after, s.fact)
      }
      this.db.prepare("UPDATE suggestions SET status='accepted', afterText=? WHERE id=?").run(after, key)
      return s
    })
    this.refresh()
    return change.about
  }

  forget(key: string) {
    transaction(this.db, () => {
      const fact = this.facts(true).find(f => f.id === key)
      if (!fact) throw new Error('Unknown fact.')
      // Keep the original transcript visible to the member. Never feed these turns back to a model.
      this.db.prepare(`INSERT OR IGNORE INTO state(name,value)
        SELECT 'forgotten:' || turn, '1' FROM mentions WHERE fact=?`).run(key)
      this.db.prepare('DELETE FROM summaries WHERE turn IN (SELECT turn FROM mentions WHERE fact=?)').run(key)
      this.db.prepare('DELETE FROM facts WHERE id=?').run(key)
      this.db.prepare('UPDATE facts SET replacedBy=NULL WHERE replacedBy=?').run(key)
    })
    this.refresh()
  }

  reflect(map = this.mapPages()) {
    const at = now(this.home)
    transaction(this.db, () => {
      const seen = new Map<string, Fact>()
      this.db.exec('UPDATE facts SET profile=0 WHERE profile=1')
      let count = 0
      for (const f of this.facts()) {
        const key = f.about + '\n' + (f.kind === 'payment' ? f.key : normalize(f.text))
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
