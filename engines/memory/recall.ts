import { label, now, pages, terms, type Related } from '@alrai/kit'
import type { Memory } from './index.ts'
import type { Context } from './types.ts'

const filler = new Set('a an and are as at be by can do does for from has he her his how i in is it me my of on or our she that the their them they this to was we what when where which who with you'.split(' '))

export function recall(memory: Memory, question: string, budget: number, related?: Related) {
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
  for (const addr of related?.(question) ?? []) hits.add(addr)
  const linked = new Set<string>()
  for (const addr of hits) {
    if (addr.startsWith('map:') || addr.startsWith('memory:f')) {
      for (const link of memory.index.links(addr)) linked.add(link.address)
    }
  }
  const clock = Date.parse(now(memory.home))
  const freshness = (date: string) => 1 / (1 + Math.max(0, clock - Date.parse(date)) / (86400000 * 21))
  const score = (addr: string) => Number(hits.has(addr)) * 4 + Number(linked.has(addr)) * 2
  const facts = memory.facts().filter(f => Date.parse(f.validFrom) <= clock)
  const suggestions = memory.suggestions().filter(s => s.correction)
  const map = pages(memory.home)
  for (const f of facts.filter(f => f.profile)) include(result.profile, label(f.about) + ': ' + f.text)

  const ranked = facts.map(f => {
    const relevance = score('memory:' + f.id) + score(f.about) + 3 * overlap(label(f.about)) + overlap(f.key + ' ' + f.text)
    return { f, rank: relevance + freshness(f.lastUsed ?? f.lastSeen) + f.confidence, relevance }
  }).sort((a, b) => b.rank - a.rank)
  const areas = new Set<string>()
  for (const { f, relevance } of ranked) {
    if (!relevance) continue
    const pending = suggestions.find(s => s.fact === f.id)
    if (pending && map.find(p => p.address === f.about)?.text.split(/\r?\n/).includes(pending.beforeText)) {
      include(result.corrections, { id: pending.id, about: f.about, text: f.text })
    }
    areas.add(f.about)
  }

  // Never send the superseded line as a current instruction to the answering model.
  for (const page of map.sort((a, b) => score(b.address) - score(a.address))) {
    if (!areas.has(page.address) && !score(page.address) && !overlap(label(page.address))) continue
    const hidden = suggestions.filter(s => result.corrections.some(c => c.id === s.id) && s.about === page.address)
    const text = page.text.split(/\r?\n/).filter(line => !hidden.some(s => s.beforeText === line))
    const relevant = text.filter(line => overlap(line))
    include(result.pages, {address: page.address, text: [...new Set([...relevant, ...text])].join('\n').slice(0, 900)})
  }
  for (const { f, relevance } of ranked) {
    if (!relevance) continue
    const { id, about, key, text, validFrom, explicit } = f
    include(result.facts, { id, about, key, text, validFrom, explicit })
  }
  const summaries = new Set<string>()
  for (const e of memory.episodes(true).sort((a, b) => score('memory:' + b.id) - score('memory:' + a.id))) {
    if (summaries.has(e.summary) || Date.parse(e.at) > clock || (!score('memory:' + e.id) && !overlap(e.summary))) continue
    summaries.add(e.summary)
    include(result.episodes, { at: e.at, summary: e.summary.slice(0, 500) })
  }
  return result
}
