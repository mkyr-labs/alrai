import { createHash } from 'node:crypto'
import { localDay } from '@alrai/kit'
import { displayDate } from '@alrai/kit/day'
import { approvals, memoryError, plannerItems, readMemory, type Item } from './sources.ts'
import { labels, type Section } from '../sections.ts'

// Keep titles and facts on one line. They are text, never Markdown instructions or images.
function plain(value: string) {
  const line = value.replace(/\s+/g, ' ').trim()
  return (line.length > 180 ? line.slice(0, 179) + '…' : line).replace(/[\\`*_[\]<>]/g, '\\$&')
}

const limit = 6
const more = (count: number, suffix: string) => `And ${count} more ${suffix}.`

function bullets(lines: string[], empty: string, suffix: string) {
  if (!lines.length) return empty
  const shown = lines.slice(0, limit)
  if (lines.length > shown.length) shown.push(more(lines.length - shown.length, suffix))
  return shown.map(line => '- ' + line).join('\n')
}

export const hash = (line: string) => createHash('sha256').update(line).digest('hex')
const memorySuffix = 'in Alrai’s memory'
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
    const text = ids.length === entry.ids.length ? line : '- ' + more(ids.length, memorySuffix)
    linked.push({ hash: hash(text), ids })
    return text + raw.slice(line.length)
  })
  if (!linked.length && !hasContent && firstRemoved >= 0)
    lines[firstRemoved] = 'No saved facts from yesterday.' + (markdown.includes('\r\n') ? '\r\n' : '\n')
  return { markdown: lines.join(''), linked }
}

const missingPlanner = "Planner isn't installed."
const plannerError = "Couldn't read Planner."
type Source = { hash: string, section?: Section, id?: string, day?: string }
type Row = { text: string, item: Item }

// Only link exact generated rows, including the original day of a repeating item.
export function pageLinks(markdown: string, sources: Source[], learned: SavedLine[]) {
  const links: Record<number, { id: string, day?: string }> = {}
  let section = ''
  markdown.split(/\r?\n/).forEach((line, i) => {
    if (line.startsWith('## ')) section = line.slice(3)
    if (!line.startsWith('- ')) return
    const key = hash(line)
    if (section === labels.learned && !line.endsWith('more ' + memorySuffix + '.')) {
      const index = learned.findIndex(l => typeof l !== 'string' && l.hash === key)
      const link = index >= 0 && learned.splice(index, 1)[0]
      if (link && typeof link !== 'string' && link.ids.length === 1) links[i] = { id: link.ids[0]! }
    } else if (section === labels.today || section === labels.todos) {
      const index = sources.findIndex(s => s.id && s.hash === key && (!s.section || labels[s.section] === section))
      if (index >= 0) {
        const { id, day } = sources.splice(index, 1)[0]!
        links[i] = { id: id!, day }
      }
    }
  })
  return links
}

function schedule(day: string, items: Item[]) {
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
  return lines.sort((a, b) => a.text.localeCompare(b.text))
}

function tasks(day: string, todos: Item[]) {
  // Planner already orders by due date and time. Only open tasks can overflow.
  const open: Row[] = [], done: Row[] = []
  for (const item of todos) {
    if (!item.day || item.day > day || (item.done && item.doneOn !== day)) continue
    const due = item.day === day ? '' : displayDate(item.day, day)
    const state = item.done ? '[x] Done' : due ? 'Overdue' : 'Due today'
    const rows = item.done ? done : open
    rows.push({ item, text: [state, due, item.time, plain(item.title)].filter(Boolean).join(' · ') })
  }
  return open.length >= limit ? open : open.concat(done.slice(0, limit - open.length))
}

export function makePage(home: string, at: string, sections: Section[], ownPending: number) {
  const day = localDay(at)
  // A reminder can lead by 24 hours, even across a 23-hour local day.
  const items = sections.includes('today')
    ? plannerItems(home, 'list', { from: day, to: localDay(at, 2) }) : undefined
  // Planner's to-do list retains the tick on a completed repeating task.
  const todos = sections.includes('todos') ? plannerItems(home, 'view') : undefined
  const search = !items?.length && !todos?.length && (items || todos) ? plannerItems(home, 'search', { query: '' }) : undefined
  const hasPlan = Boolean(items?.length || todos?.length || search?.length)
  const learned = sections.includes('learned')
  const memory = learned || sections.includes('approvals') ? readMemory(home, at, learned && localDay(at, -1)) : undefined
  const blocks = new Map<Section, string>()
  const linked: LinkedLine[] = []
  const sources: Source[] = []
  for (const section of sections) {
    let rows: Row[] | undefined | null
    switch (section) {
      case 'today':
        rows = items && schedule(day, items)
        break
      case 'todos':
        rows = todos && tasks(day, todos)
        break
      case 'approvals':
        blocks.set(section, approvals(home, ownPending, memory?.pending))
        break
      case 'learned': {
        if (!memory) {
          blocks.set(section, memoryError)
          continue
        }
        const facts = memory.learned
        const list = bullets(facts.map(f => plain(f.text)), 'No new facts yesterday.', memorySuffix)
        if (facts.length) list.split('\n').forEach((line, i) => {
          const ids = i === limit ? facts.slice(limit).map(f => f.id) : [facts[i]!.id]
          linked.push({ hash: hash(line), ids })
        })
        blocks.set(section, list)
        continue
      }
    }
    if (section !== 'approvals') {
      const empty = section === 'today' ? (hasPlan ? 'No events or reminders today.' : 'Planner has nothing yet.')
        : hasPlan || items ? 'Nothing due or overdue.' : 'Planner has nothing yet.'
      const suffix = section === 'todos' ? 'to do in Planner' : 'in Planner'
      blocks.set(section, rows === undefined ? missingPlanner : rows === null || search === null
        ? plannerError : bullets(rows.map(row => row.text), empty, suffix))
    }
    blocks.get(section)!.split('\n').forEach((line, i) => {
      const item = i < limit ? rows?.[i]?.item : undefined
      sources.push({ section, hash: hash(line), ...(item && { id: item.id, day: item.day }) })
    })
  }
  const page = [`# Daily brief · ${displayDate(day)}`, ...sections.flatMap(key => ['## ' + labels[key], blocks.get(key)])]
  return { markdown: page.join('\n\n') + '\n', linked, sources, blocks }
}

const liveHeadings = new Map((['today', 'todos', 'approvals'] as const).map(key => ['## ' + labels[key], key]))

// Before live pages, only individual Planner bullets had hashes. Recognize
// the exact status lines that shipped with those pages, never arbitrary notes.
function oldStatus(section: Section, text: string) {
  if (section === 'approvals') return /^(1 change is|\d+ changes are) waiting for your OK\.$/.test(text)
  return text === missingPlanner || text === 'Planner has nothing yet.' ||
    text === (section === 'today' ? 'No events or reminders today.' : 'Nothing due or overdue.') ||
    /^- And \d+ more in Planner\.$/.test(text)
}

// Keep the sections chosen when the page was made and leave the member's
// text and line endings alone. Yesterday's facts have their own Forget check.
export function updateToday(home: string, at: string, markdown: string, previous: Source[], ownPending: number) {
  const parts = markdown.split(/(?=^#{1,2} )/m)
  const sections = new Map<Section, number>()
  parts.forEach((part, i) => {
    const key = liveHeadings.get(part.split(/\r?\n/, 1)[0]!)
    if (key && !sections.has(key)) sections.set(key, i)
  })
  if (!sections.size) return
  const { blocks, sources } = makePage(home, at, [...sections.keys()], ownPending)
  const legacy = !previous.some(source => source.section)
  for (const [section, i] of sections) {
    const part = parts[i]!
    const eol = part.includes('\r\n') ? '\r\n' : '\n'
    const next = blocks.get(section)!.replaceAll('\n', eol)
    // Never trade the last saved Planner entries for a read error. Track
    // the warning like any generated line so it goes away on recovery.
    if (next === plannerError) {
      const warning = plannerError + ' Showing saved entries.'
      const lines = part.split(eol)
      const keys = new Set(lines.filter(line => line.startsWith('- ')).map(hash))
      const saved = previous.filter(s => (!s.section || s.section === section) && keys.has(s.hash))
      if (saved.some(s => s.id)) {
        sources.find(s => s.section === section)!.hash = hash(warning)
        sources.push(...saved)
        if (!lines.includes(warning)) lines.splice(lines[1] === '' ? 2 : 1, 0, warning)
        parts[i] = lines.join(eol)
        continue
      }
    }
    let replaced = false
    const lines = part.split(/(?<=\n)/).map(raw => {
      const line = raw.replace(/\r?\n$/, '')
      if (!line || line.startsWith('#')) return raw
      const key = hash(line)
      const index = previous.findIndex(s => s.hash === key && (!s.section || s.section === section))
      if (index >= 0) previous.splice(index, 1)
      else if (!legacy || !oldStatus(section, line)) return raw
      if (replaced) return ''
      replaced = true
      return next + raw.slice(line.length)
    })
    if (!replaced) lines.splice(1, 0, eol + next + eol)
    parts[i] = lines.join('')
  }
  return { markdown: parts.join(''), sources }
}
