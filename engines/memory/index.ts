import type { DatabaseSync } from 'node:sqlite'
import { Lookup, database, id, label, localDay, mapPath, now, pages, readPage, transaction, writePage, type Item, type Page, type Related } from '@alrai/kit'
import { append, sessions, turns, type Turn } from './sessions.ts'
import { schema } from './schema.ts'
import { recall } from './recall.ts'
import { changedDay, matchStatement, substitute } from './statements.ts'
import { datedLine, selectVersions, startsOn } from './dates.ts'
import { calculation, currencyFor, currencyOf, paymentMatch, withCurrency } from './money.ts'
import { readOnly, stated } from './details.ts'
import type { Action, Context, Episode, Fact, Notes, Observation, Suggestion } from './types.ts'

export type * from './types.ts'
export type { Turn }
export { turns, sessions } from './sessions.ts'
export { readOnly } from './details.ts'

const file = 'memory/memory.sqlite'
const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')
const lines = (text: string) => text.split(/\r?\n/)
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''

export function quoted(message: string, quote: string) {
  const phrase = words(quote)
  return !!phrase && (' ' + words(message) + ' ').includes(' ' + phrase + ' ')
}

function datedChange(prior: Fact, item: Observation, at: string) {
  if (item.kind === 'event' || item.action === 'remove') return
  const effective = startsOn(item.quote, at)
  if (!effective || effective <= at) return
  return datedLine(withCurrency(prior.text, currencyOf(item.quote)), item.text, effective)
}

// A narrow contradiction rule for the same statement with a different schedule.
// Keep distinct subjects, actions and one-off events separate.
function scheduleSlot(f: Pick<Fact, 'kind' | 'text' | 'key'>) {
  if (f.kind === 'event') return
  const value = /\b(?:\d{1,2}(?:st|nd|rd|th)|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|\d{1,2}:\d\d(?:\s?[ap]m)?)\b/gi
  if (f.text.match(value)?.length !== 1) return
  const pattern = words(f.text.replace(value, ' scheduledvalue ')).split(' ')
    .filter(w => !['now', 'instead', 'the'].includes(w)).join(' ')
  const subject = pattern === 'scheduledvalue' ? words(f.key).replace(/\b(date|day|time)\b/g, '').trim() : pattern
  return subject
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
    this.db.exec(schema)
    this.index = new Lookup(home)
    this.refresh()
  }

  close() {
    this.db.close()
    this.index.close()
  }

  facts(history = false): Fact[] {
    const at = now(this.home)
    const rows = this.db.prepare('SELECT * FROM facts ' + (history ? '' :
      'WHERE validFrom <= ? AND (validUntil IS NULL OR validUntil > ?) ') + 'ORDER BY created DESC, rowid DESC')
    return rows.all(...(history ? [] : [at, at])) as unknown as Fact[]
  }

  // Dismissing a Map suggestion keeps the independent fact. Once superseded,
  // the rejected wording is not part of the member's approved change history.
  visibleFacts() {
    const dismissed = new Set(this.db.prepare("SELECT fact FROM suggestions WHERE status='rejected'").all().map(row => row.fact))
    return this.facts(true).filter(f => !f.validUntil || !dismissed.has(f.id))
  }

  // A hand edit ends the previous approval or correction as evidence.
  // Removing the whole Map must not erase the independent memory.
  evidence(pages: Page[]) {
    const changes = this.db.prepare("SELECT * FROM suggestions WHERE status IN ('accepted','pending')").all()
    const stale = new Set(changes.filter(s => {
      const page = pages.find(p => p.address === s.about)
      const line = String(s.status === 'accepted' ? s.afterText : s.beforeText)
      return page && line && !matchStatement(page.text, [line]) && !lines(page.text).includes(line)
    }).map(s => s.fact))
    return this.facts(true).filter(f => !stale.has(f.replacedBy ?? f.id))
  }

  details(message: string, at: string) {
    const pages = this.mapPages()
    const { facts, scoped, requested } = selectVersions(this.evidence(pages), at, readOnly(message) ? message : '')
    const currency = currencyFor(facts, message)
    const explicit = stated(message, at, pages, facts)
    const total = calculation(message, at, facts, currency, scoped, requested)
    const change = explicit.find(f => f.replaces && startsOn(f.quote, at))
    const previous = change && facts.find(f => f.id === change.replaces)
    const dated = change && previous && datedChange(previous, change, at)
    const status = dated ?? this.paymentStatus(message, at, facts, pages)
    return { currency, explicit, total, status }
  }

  private paymentStatus(message: string, at: string, facts: Fact[], pages: Page[]) {
    if (!/\b(?:log|saved?|record)\b/i.test(message) || !/\bincome\b/i.test(message)) return
    const matches = facts.filter(f => f.kind === 'event' && f.about.endsWith('/income') && paymentMatch(f, message, at))
    if (matches.length !== 1) return
    const fact = matches[0]!
    const page = pages.find(p => p.address === fact.about)
    if (page && matchStatement(page.text, [fact.text])) return 'Your Income page lists this payment. “' + fact.text + '”'
    if (this.suggestions().some(s => s.fact === fact.id)) return 'This payment is waiting for your OK.'
    return 'This payment isn’t on your Income page.'
  }

  suggestions(): Suggestion[] {
    return this.db.prepare("SELECT * FROM suggestions WHERE status='pending' ORDER BY rowid").all() as unknown as Suggestion[]
  }

  private currentSummaries() {
    return this.db.prepare(`SELECT * FROM summaries s WHERE NOT EXISTS (
      SELECT 1 FROM mentions m JOIN facts f ON m.fact=f.id WHERE m.turn=s.turn AND f.validUntil IS NOT NULL
    ) ORDER BY at DESC,rowid DESC`).all()
  }

  episodes(current = false): Episode[] {
    const groups = new Map<string, Episode>()
    const rows = current ? this.currentSummaries() : this.db.prepare('SELECT * FROM summaries ORDER BY at DESC,rowid DESC').all()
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
    this.index.sync([...map, ...sessions(this.home, this.warn), ...facts, ...episodes], rebuild)
  }

  recent(session: string, forPrompt = false) {
    const at = now(this.home)
    const forgotten = this.db.prepare("SELECT 1 FROM state WHERE name='forgotten:' || ?")
    return turns(this.home, session, this.warn)
      .filter(t => Date.parse(t.at) <= Date.parse(at) && !(forPrompt && forgotten.get(t.id))).slice(-6)
      .map(t => ({ at: t.at, day: localDay(t.at), user: t.user.slice(-1000), answer: t.answer.slice(-1000) }))
  }

  recall(question: string, budget = 2000, related?: Related, recent: Pick<Turn, 'user' | 'answer'>[] = []) {
    return recall(this, question, budget, related, recent)
  }

  // A single, immutable log record contains both messages. Models cannot write files.
  remember(turn: Turn, notes: Notes, context: Context, mentioned: string[] = []) {
    const map = this.mapPages()
    const warnings: string[] = []
    append(this.home, turn)
    transaction(this.db, () => {
      this.db.prepare('INSERT INTO summaries VALUES (?,?,?,?)').run(turn.id, turn.session, turn.at, notes.summary)
      for (const key of mentioned) this.db.prepare('UPDATE suggestions SET mentioned=1 WHERE id=?').run(key)
      const mention = this.db.prepare('INSERT OR IGNORE INTO mentions SELECT ?,id FROM facts WHERE id=?')
      for (const item of notes.facts) {
        const key = this.observe(turn, item, context, map)
        if (key) mention.run(turn.id, key)
      }
      for (const f of context.facts) {
        if (!notes.usedFacts?.includes(f.id)) continue
        if (mention.run(turn.id, f.id).changes) this.db.prepare('UPDATE facts SET lastUsed=? WHERE id=?').run(turn.at, f.id)
      }
    })
    this.refresh()
    return warnings
  }

  private observe(turn: Turn, item: Observation, context: Context, map: Page[]) {
    const about = mapPath(item.about)
    const change = item.action === 'change' || item.action === 'remove'
    if (!quoted(turn.user, item.quote)) return
    const current = this.facts(true).filter(f => f.about === about && !f.validUntil)
    const additional = item.action === 'add' && !item.replaces
    const slot = change && scheduleSlot(item)
    const target = current.find(f => f.id === item.replaces && context.facts.some(c => c.id === f.id)) ??
      (slot ? current.find(f => f.explicit && scheduleSlot(f) === slot) : undefined)
    let key = target?.key ?? normalize(item.key)
    if (additional && current.some(f => f.key === key && normalize(f.text) !== normalize(item.text))) {
      key += ' ' + normalize(item.text)
    }
    const prior = target ?? current.find(f => f.key === key || normalize(f.text) === normalize(item.text))
    const at = turn.at
    if (prior && normalize(prior.text) === normalize(item.text)) {
      this.db.prepare(`UPDATE facts SET confidence=max(confidence,?), explicit=1,
        days=days+?, lastSeen=max(lastSeen,?) WHERE id=?`)
        .run(item.confidence, Number(localDay(prior.lastSeen) < localDay(at)), at, prior.id)
      return prior.id
    }
    const from = prior && item.kind !== 'event' && startsOn(item.quote, at)
    const effective = from && from > at ? from : at
    if (prior && effective < prior.validFrom) return

    const previous = prior && this.db.prepare(`SELECT action, status, beforeText, afterText FROM suggestions
      WHERE fact=? AND status IN ('accepted','pending')`).get(prior.id)
    const next = id('f')
    if (prior) this.replace(prior.id, next, effective)
    this.db.prepare(`INSERT INTO facts(id,about,key,kind,text,source,turn,created,validFrom,confidence,lastSeen,explicit)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`).run(next, about, key, item.kind, item.text, 'chat:' + turn.session,
        turn.id, at, effective, item.confidence, at)

    const page = map.find(p => p.address === about)
    const body = page?.text ?? ''
    const original = previous?.status === 'accepted' ? previous.afterText : previous?.beforeText
    // An unverified paragraph or compound sentence is never a safe replacement target.
    const simple = item.oldLine.length <= 240 && !/[,;|]|\b(and|also|but|plus)\b/i.test(item.oldLine)
    if (matchStatement(body, [item.text])) return next
    const mapOnly = !prior && !current.some(f => f.key === normalize(item.key))
    const old = matchStatement(body, [original, prior?.text, simple ? item.oldLine : '']) ??
      (mapOnly && (additional || item.action === 'change') && !item.oldLine && item.kind !== 'event'
        ? changedDay(body, item.text) : undefined)
    const reason = item.reason.trim() || 'The member gave an updated detail.'
    const dated = prior && datedChange(prior, item, at)
    if (change || (mapOnly && additional && old) ||
        (prior && (old || item.replaces || previous?.status === 'accepted' || previous?.action === 'change'))) {
      // A pending addition was never written, even if the page already has other notes.
      const waitingAdd = previous?.status === 'pending' && previous.action === 'add'
      if (item.action !== 'remove' && (!page || (!old && (waitingAdd || (!item.oldLine.trim() && !original))))) {
        this.propose(next, 'add', '', reason, true, dated)
      } else {
        this.propose(next, item.action === 'remove' ? 'remove' : 'change', old ?? '',
          old ? reason : reason + ' No single statement matched. Edit this page by hand.', true, dated)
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
        this.db.prepare('UPDATE facts SET text=? WHERE id=?').run(after, s.fact)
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
