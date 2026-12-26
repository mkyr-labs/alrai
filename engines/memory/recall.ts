import { label, localDay, now, terms, type Page, type Related } from '@alrai/kit'
import type { Memory } from './index.ts'
import type { Context, Fact } from './types.ts'
import type { Turn } from './sessions.ts'
import { locate, matchStatement, substitute } from './statements.ts'

const filler = new Set('a an and are as at be by can do does for from has he her his how i in is it me my of on or our she that the their them they this to was we what when where which who with you'.split(' '))

function dateIn(question: string, clock: number) {
  const date = question.match(/\b\d{4}-\d\d-\d\d\b/)?.[0]
  if (date) return date
  const last = question.toLowerCase().match(/\blast (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/)?.[1]
  const weekday = last && ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'].indexOf(last)
  const days = typeof weekday === 'number' ? (new Date(clock).getDay() - weekday + 7) % 7 || 7
    : /\byesterday\b/i.test(question) ? 1 : /\btoday\b/i.test(question) ? 0 : undefined
  return days === undefined ? undefined : localDay(clock, -days)
}

export function recall(memory: Memory, question: string, budget: number, related?: Related, history: Pick<Turn, 'user' | 'answer'>[] = []) {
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
  const linked = new Set<string>()
  for (const addr of hits) {
    if (addr.startsWith('map:') || addr.startsWith('memory:f')) {
      for (const link of memory.index.links(addr)) linked.add(link.address)
    }
  }
  const clock = Date.parse(now(memory.home))
  const day = dateIn(question, clock)
  const recent = /\b(lately|recently|recent|catch me up)\b/i.test(question)
  const freshness = (date: string) => 1 / (1 + Math.max(0, clock - Date.parse(date)) / (86400000 * 21))
  const score = (addr: string) => Number(hits.has(addr)) * 4 + Number(linked.has(addr)) * 2 + (recentHits.get(addr) ?? 0)
  const map = memory.mapPages()
  const pending = memory.suggestions().filter(s => s.correction)
  const stale = new Set(pending.filter(s => s.beforeText &&
    !locate(map.find(p => p.address === s.about)?.text ?? '', s.beforeText)).map(s => s.fact))
  const suggestions = pending.filter(s => !stale.has(s.fact))
  const facts = memory.facts().filter(f => Date.parse(f.validFrom) <= clock && !stale.has(f.id))
  const edits = memory.db.prepare("SELECT fact,afterText FROM suggestions WHERE status='accepted'").all()
  for (const f of facts) {
    const edited = edits.find(e => e.fact === f.id)?.afterText
    if (edited && matchStatement(map.find(p => p.address === f.about)?.text ?? '', [edited])) f.text = String(edited)
    if (f.profile) include(result.profile, label(f.about) + ': ' + f.text)
  }

  const ranked = facts.map(f => {
    const relevance = score('memory:' + f.id) + score(f.about) + 3 * overlap(label(f.about)) +
      overlap(f.key + ' ' + f.text) + (day === localDay(f.validFrom) ? 8 : 0)
    const used = f.lastUsed && f.lastUsed > f.lastSeen ? f.lastUsed : f.lastSeen
    return { f, used, rank: relevance + freshness(used) + f.confidence, relevance }
  })

  function addFact(f: Fact) {
    const pending = suggestions.find(s => s.fact === f.id)
    if (pending) include(result.corrections, { id: pending.id, about: f.about, text: f.text })
    const { id, about, key, text, validFrom } = f
    include(result.facts, { id, about, key, text, validFrom })
  }

  function addPage(page: Page) {
    let body = page.text
    for (const s of suggestions) {
      if (s.about === page.address && s.beforeText && locate(body, s.beforeText)) body = substitute(body, s.beforeText, '')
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
  const matches = ranked.filter(r => r.relevance).sort((a, b) => b.rank - a.rank)
  const areas = new Set(matches.map(r => r.f.about))
  const priority = (p: Page) => score(p.address) + overlap(label(p.address)) + Number(areas.has(p.address))
  addPairs(matches, map.filter(priority).sort((a, b) => priority(b) - priority(a)))
  const summaries = new Set<string>()
  const episodes = memory.episodes(true)
  const latest = new Set(recent ? episodes.filter(e => e.scope === 'day').slice(0, 5) : [])
  const weight = (e: typeof episodes[number]) => (e.scope === 'day' && e.name === day ? 20 : 0)
    + (latest.has(e) ? 10 : 0) + score('memory:' + e.id) + overlap(e.summary)
  for (const e of episodes.sort((a, b) => weight(b) - weight(a))) {
    if (summaries.has(e.summary) || Date.parse(e.at) > clock || !weight(e)) continue
    summaries.add(e.summary)
    include(result.episodes, { at: e.at, summary: e.summary.slice(0, 500) })
  }
  // Leave search hits first, then use otherwise empty space for general planning questions.
  addPairs(ranked.filter(r => !r.relevance).sort((a, b) => b.used.localeCompare(a.used)),
    map.filter(p => !priority(p) && p.text.trim()).sort((a, b) => b.modified - a.modified))
  return result
}
