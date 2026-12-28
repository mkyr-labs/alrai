import { label, localDay, now, terms, type Page, type Related } from '@alrai/kit'
import type { Memory } from './index.ts'
import type { Context, Fact } from './types.ts'
import type { Turn } from './sessions.ts'
import { hasSchedule, locate, substitute } from './statements.ts'
import { period, selectVersions } from './dates.ts'
import { currencyFor, measureText } from './money.ts'
import { filler, itemWords, matchesProperty } from './items.ts'

export function recall(memory: Memory, question: string, budget: number, related?: Related, history: Pick<Turn, 'user' | 'answer'>[] = [], day?: string,
  snapshot = memory.snapshot()) {
  const result: Context = { profile: [], pages: [], facts: [], episodes: [], corrections: [] }
  // Estimate three UTF-8 bytes per token, including JSON and references.
  const fits = () => Buffer.byteLength(JSON.stringify(result)) <= budget * 3
  function include<T>(list: T[], value: T) {
    list.push(value)
    if (fits()) return true
    list.pop()
    return false
  }
  const keywords = terms(question).filter(w => !filler.has(w))
  const overlap = (text: string) => {
    const words = new Set(terms(text))
    return keywords.reduce((sum, w) => sum + Number(words.has(w)), 0)
  }
  const hits = new Set(memory.index.search(keywords.join(' '), 24).map(v => v.address))
  // Follow-ups often name only the new value. The latest turn should outweigh older topics.
  const recentHits = new Map<string, number>()
  for (const [i, turn] of history.slice(-3).reverse().entries()) {
    const query = terms(turn.user + ' ' + turn.answer).filter(w => !filler.has(w)).join(' ')
    for (const hit of memory.index.search(query, 12)) {
      if (!recentHits.has(hit.address)) recentHits.set(hit.address, 1 / (i + 1))
    }
  }
  for (const addr of related?.(question) ?? []) hits.add(addr)
  const linked = memory.index.linkedAddresses([...hits].filter(addr =>
    addr.startsWith('map:') || addr.startsWith('memory:f')))
  const clock = Date.parse(now(memory.home))
  const at = new Date(clock).toISOString()
  day ??= period(question, at)?.until
  const freshness = (date: string) => 1 / (1 + Math.max(0, clock - Date.parse(date)) / (86400000 * 21))
  const score = (addr: string) => Number(hits.has(addr)) * 4 + Number(linked.has(addr)) * 2 + (recentHits.get(addr) ?? 0)
  const { map, versions } = snapshot
  const pending = memory.suggestions().filter(s => s.correction)
  const facts = selectVersions(versions, at, day)
  const currency = currencyFor(facts)
  const suggestions = pending.filter(s => facts.some(f => f.id === s.fact))
  for (const f of facts) {
    if (f.profile) include(result.profile, label(f.about) + ': ' + f.text)
  }

  const time = hasSchedule(question)
  const asked = new Set(itemWords(question))
  const ranked = facts.map(f => {
    const direct = overlap([f.person, f.role, f.text, f.key, label(f.about)].join(' ')) +
      (f.kind === 'person' && matchesProperty(f.key, asked) ? 2 : 0) +
      (time && !f.flow && hasSchedule(f.text) ? 2 : 0) +
      (day === localDay(f.validFrom) ? 2 : 0)
    const relevance = score('memory:' + f.id) + score(f.about) + 5 * direct
    const used = f.lastUsed && f.lastUsed > f.lastSeen ? f.lastUsed : f.lastSeen
    return { f, direct, used, rank: relevance + freshness(used) + f.confidence, relevance }
  })

  function addFact(f: Fact) {
    const pending = suggestions.find(s => s.fact === f.id)
    if (pending) include(result.corrections, { id: pending.id, about: f.about, text: f.text })
    const { id, about, key, kind, validFrom, validUntil, amount, flow, person, role } = f
    const text = measureText(f, f.flow ? '' : currency)
    include(result.facts, { id, about, key, kind, text, validFrom, validUntil,
      ...(f.pending && { pending: f.pending }), ...((amount || flow) && { amount, currency: f.currency, flow }), ...(person && { person, role }) })
  }

  const declined = memory.declinedCopies(at)
  function addPage(page: Page) {
    let body = page.text
    // Older approvals sometimes appended a corrected receipt instead of
    // editing the first line. Hide only exact, superseded receipt lines.
    for (const f of versions) {
      if (f.about !== page.address || !f.flow || !f.replacedBy || !f.validUntil || f.validUntil > at) continue
      if (locate(body, f.text)) body = substitute(body, f.text, '')
    }
    // A current Map line cannot stand in for its historical version.
    if (day) {
      for (const f of facts.filter(f => f.about === page.address && f.replacedBy)) {
        const newer = versions.filter(v => v.about === f.about && v.key === f.key && v.validFrom > f.validFrom)
        for (const v of newer) {
          if (locate(body, v.text)) body = substitute(body, v.text, f.text)
        }
      }
    }
    for (const s of [...suggestions, ...declined]) {
      const old = String(s.beforeText)
      if (s.about === page.address && old && locate(body, old)) body = substitute(body, old, '')
    }
    const text = body.split(/\r?\n/)
    const relevant = text.filter(line => overlap(line))
    include(result.pages, {address: page.address, text: [...new Set([...relevant, ...text])].join('\n').slice(0, 900)})
  }

  function addPairs(selected: { f: Fact }[], selectedPages: Page[]) {
    for (let i = 0; i < Math.max(selected.length, selectedPages.length); i++) {
      const fact = selected[i]?.f
      const page = selectedPages[i]
      if (fact) addFact(fact)
      if (page) addPage(page)
    }
  }
  // Leave space for the actual statements before following indirect links.
  const matches = ranked.filter(r => r.direct).sort((a, b) => b.rank - a.rank)
  const areas = new Set(matches.map(r => r.f.about))
  const priority = (p: Page) => 4 * overlap(label(p.address)) + overlap(p.text) + Number(areas.has(p.address))
  addPairs(matches, map.filter(priority).sort((a, b) => priority(b) - priority(a)))
  // A translated item can share only a verb with other receipts on
  // the same page. Give their IDs a chance before unrelated pages.
  const money = matches.filter(r => r.f.flow)
  // A payer or a shared item already identifies the receipt. Only a
  // question with nothing but a payment verb in common needs siblings.
  const vague = money.every(({ f }) => !overlap(f.person ?? '') && itemWords(f.text).filter(w => asked.has(w)).length <= 1)
  const paymentPages = new Set(vague ? money.map(r => r.f.about) : [])
  const indirect = ranked.filter(r => !r.direct).sort((a, b) => b.rank - a.rank || b.used.localeCompare(a.used))
  const sibling = (f: Fact) => f.kind === 'payment' && paymentPages.has(f.about)
  for (const { f } of indirect) if (sibling(f)) addFact(f)
  // An overview may have no shared words with a hand-written page.
  // Give short, independent pages a chance before filling the budget
  // with indirect chat history and subjects already covered by facts.
  const covered = new Set(versions.filter(f => f.flow).map(f => f.about))
  for (const p of map) {
    if (!priority(p) && !covered.has(p.address) && p.text.trim() && p.text.length <= 300) addPage(p)
  }
  const summaries = new Set<string>()
  const episodes = memory.episodes(true)
  const weight = (e: typeof episodes[number]) => (e.scope === 'day' && e.name === day ? 20 : 0)
    + score('memory:' + e.id) + 5 * overlap(e.summary)
  for (const e of episodes.sort((a, b) => weight(b) - weight(a))) {
    if (summaries.has(e.summary) || Date.parse(e.at) > clock || !weight(e)) continue
    summaries.add(e.summary)
    include(result.episodes, { at: e.at, summary: e.summary.slice(0, 500) })
    if (result.episodes.length >= 5) break
  }
  // Leave search hits first, then use otherwise empty space for general planning questions.
  addPairs(indirect.filter(r => !sibling(r.f)),
    map.filter(p => !priority(p) && p.text.trim() && !result.pages.some(page => page.address === p.address))
      .sort((a, b) => score(b.address) - score(a.address) || b.modified - a.modified))
  return result
}
