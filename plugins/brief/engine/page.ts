import { createHash } from 'node:crypto'
import { localDay, readPlugin } from '@alrai/kit'
import { displayDate } from '@alrai/kit/day'
import { memoryDigest } from '@alrai/memory'
import manifest from '../plugin.json' with { type: 'json' }
import { labels, type Section } from '../sections.ts'

type Item = {
  id: string, kind: 'todo' | 'event', day: string, time: string, title: string, done: boolean, reminder: number | null,
}

// Keep titles and facts on one line. They are text, never Markdown instructions or images.
function plain(value: string) {
  const line = value.replace(/\s+/g, ' ').trim()
  return (line.length > 180 ? line.slice(0, 179) + '…' : line).replace(/[\\`*_[\]<>]/g, '\\$&')
}

const limit = 6
const more = (count: number, source: string) => `And ${count} more in ${source}.`

function bullets(lines: string[], empty: string, source: string) {
  if (!lines.length) return empty
  const shown = lines.slice(0, limit)
  if (lines.length > shown.length) shown.push(more(lines.length - shown.length, source))
  return shown.map(line => '- ' + line).join('\n')
}

export const hash = (line: string) => createHash('sha256').update(line).digest('hex')
const memoryName = 'Alrai’s memory'
type LinkedLine = { hash: string, ids: string[] }
export type SavedLine = LinkedLine | string // Older briefs stored just the IDs.

// Only an exact, previously generated bullet can be removed. Consume each match
// once, even if a member added another copy, and preserve the original line endings.
export function refreshLearned(markdown: string, saved: SavedLine[], live: Map<string, string>, forgotten: Set<string>) {
  const candidates: LinkedLine[] = []
  const linked: SavedLine[] = []
  for (const entry of saved) {
    if (typeof entry !== 'string') candidates.push(entry)
    else if (live.has(entry)) candidates.push({ hash: hash('- ' + plain(live.get(entry)!)), ids: [entry] })
    else linked.push(entry)
  }
  let inSection = false
  let firstRemoved = -1
  let hasContent = false
  const lines = markdown.split(/(?<=\n)/).map((raw, position) => {
    const line = raw.replace(/\r?\n$/, '')
    if (/^#{1,2} /.test(line)) {
      inSection = line === '## ' + labels.learned
      return raw
    }
    if (!inSection || !line.trim()) return raw
    const key = hash(line)
    const index = candidates.findIndex(c => c.hash === key)
    if (index < 0) {
      hasContent = true
      return raw
    }
    const entry = candidates.splice(index, 1)[0]!
    const ids = entry.ids.filter(id => !forgotten.has(id))
    if (!ids.length) {
      if (firstRemoved < 0) firstRemoved = position
      return ''
    }
    // Only the overflow count can have multiple IDs.
    const text = ids.length === entry.ids.length ? line : '- ' + more(ids.length, memoryName)
    linked.push({ hash: hash(text), ids })
    return text + raw.slice(line.length)
  })
  if (!linked.length && !hasContent && firstRemoved >= 0)
    lines[firstRemoved] = 'No saved facts from yesterday.' + (markdown.includes('\r\n') ? '\r\n' : '\n')
  return { markdown: lines.join(''), linked }
}

const missingPlanner = "Planner isn't installed."
type Source = { hash: string, id: string, day: string }
type Row = { text: string, item: Item }

function plannerLines(rows: Row[], empty: string, sources: Source[]) {
  for (const { text, item } of rows.slice(0, limit))
    sources.push({ hash: hash('- ' + text), id: item.id, day: item.day })
  return bullets(rows.map(row => row.text), empty, 'Planner')
}

// Only link exact generated rows, including the original day of a repeating item.
export function pageLinks(markdown: string, sources: Source[], learned: SavedLine[]) {
  const links: Record<number, { id: string, day?: string }> = {}
  let section = ''
  markdown.split(/\r?\n/).forEach((line, i) => {
    if (line.startsWith('## ')) section = line.slice(3)
    if (!line.startsWith('- ')) return
    const key = hash(line)
    if (section === labels.learned && !line.endsWith('more in ' + memoryName + '.')) {
      const index = learned.findIndex(l => typeof l !== 'string' && l.hash === key)
      const link = index >= 0 && learned.splice(index, 1)[0]
      if (link && typeof link !== 'string' && link.ids.length === 1) links[i] = { id: link.ids[0]! }
    } else if (section === labels.today || section === labels.todos) {
      const index = sources.findIndex(s => s.hash === key)
      if (index >= 0) {
        const { id, day } = sources.splice(index, 1)[0]!
        links[i] = { id, day }
      }
    }
  })
  return links
}

function schedule(day: string, items: Item[] | undefined, hasPlan: boolean, sources: Source[]) {
  if (!items) return missingPlanner
  const lines: Row[] = []
  for (const item of items) {
    if (item.done) continue
    const title = plain(item.title)
    const due = item.reminder === null ? null : Date.parse(item.day + 'T' + item.time) - item.reminder * 60_000
    const reminder = due !== null && localDay(due) === day ? new Date(due).toTimeString().slice(0, 5) : ''
    if (item.kind === 'event' && item.day === day) {
      lines.push({ item, text: `${item.time} · ${title}` + (reminder ? ` · Reminder at ${reminder}` : '') })
    } else if (reminder) {
      const when = item.day === day ? '' : ` (${displayDate(item.day, day)} at ${item.time})`
      lines.push({ item, text: `${reminder} · Reminder · ${title}${when}` })
    }
  }
  lines.sort((a, b) => a.text.localeCompare(b.text))
  return plannerLines(lines, items.length || hasPlan ? 'No events or reminders today.' : 'Planner has nothing yet.', sources)
}

export function makePage(home: string, at: string, sections: Section[], ownPending: number) {
  const day = localDay(at)
  // A reminder can lead by 24 hours, even across a 23-hour local day.
  const items = sections.includes('today')
    ? readPlugin<Item[]>(home, manifest, 'planner.list', { from: day, to: localDay(at, 2) }) : undefined
  const plan = sections.includes('todos') || items?.length === 0
    ? readPlugin<Item[]>(home, manifest, 'planner.search', { query: '' }) : undefined
  const learned = sections.includes('learned')
  const memory = learned || sections.includes('approvals') ? memoryDigest(home, at, learned && localDay(at, -1)) : undefined
  const page = [`# Daily brief · ${displayDate(day)}`]
  const linked: LinkedLine[] = []
  const sources: Source[] = []
  for (const section of sections) {
    page.push('## ' + labels[section])
    switch (section) {
      case 'today':
        page.push(schedule(day, items, Boolean(plan?.length), sources))
        break
      case 'todos': {
        if (!plan) {
          page.push(missingPlanner)
          break
        }
        const due = plan.filter(item => item.kind === 'todo' && !item.done && item.day && item.day <= day).map(item => {
          const date = item.day === day ? 'Due today' : 'Overdue · ' + displayDate(item.day, day)
          return { item, text: [date, item.time, plain(item.title)].filter(Boolean).join(' · ') }
        })
        const empty = plan.length || sections.includes('today') ? 'Nothing due or overdue.' : 'Planner has nothing yet.'
        page.push(plannerLines(due, empty, sources))
        break
      }
      case 'approvals': {
        let count = ownPending + memory!.pending
        for (const name of manifest.reads.filter(name => name.endsWith('.pending'))) {
          count += readPlugin<unknown[]>(home, manifest, name)?.length ?? 0
        }
        page.push(count === 1 ? '1 change is waiting for your OK.' : `${count} changes are waiting for your OK.`)
        break
      }
      case 'learned': {
        const facts = memory!.learned
        const list = bullets(facts.map(f => plain(f.text)), 'No new facts yesterday.', memoryName)
        if (facts.length) list.split('\n').forEach((line, i) => {
          const ids = i === limit ? facts.slice(limit).map(f => f.id) : [facts[i]!.id]
          linked.push({ hash: hash(line), ids })
        })
        page.push(list)
      }
    }
  }
  return { markdown: page.join('\n\n') + '\n', linked, sources }
}
