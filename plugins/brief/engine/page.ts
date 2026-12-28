import { localDay, readPlugin } from '@alrai/kit'
import { displayDate } from '@alrai/kit/day'
import { memoryDigest } from '@alrai/memory'
import manifest from '../plugin.json' with { type: 'json' }

export const labels = {
  today: 'Today', todos: 'To-dos', approvals: 'Needs your OK', learned: 'What Alrai learned yesterday',
}
export type Section = keyof typeof labels

type Item = {
  kind: 'todo' | 'event', day: string, time: string, title: string, done: boolean, reminder: number | null,
}

// Keep titles and facts on one line. They are text, never Markdown instructions or images.
function plain(value: string) {
  const line = value.replace(/\s+/g, ' ').trim()
  return (line.length > 180 ? line.slice(0, 179) + '…' : line).replace(/[\\`*_[\]<>]/g, '\\$&')
}

function bullets(lines: string[], empty: string, source: string) {
  if (!lines.length) return empty
  const shown = lines.slice(0, 6)
  if (lines.length > shown.length) shown.push(`And ${lines.length - shown.length} more in ${source}.`)
  return shown.map(line => '- ' + line).join('\n')
}

type Fact = { id: string, text: string }

function learnedLines(facts: Fact[]) {
  return bullets(facts.map(f => plain(f.text)), 'No new facts yesterday.', 'Alrai’s memory')
}

// Keep the other sections, handwritten notes and line endings intact. Older pages
// have no IDs, so only retain lines that still match a fact from the original day.
export function refreshLearned(markdown: string, facts: Fact[], legacy: boolean) {
  const block = new RegExp('(^## ' + labels.learned + '\\r?\\n\\r?\\n)(- [^\\r\\n]*(?:\\r?\\n- [^\\r\\n]*)*)', 'm')
  const match = block.exec(markdown)
  if (!match) return { markdown, ids: [] }
  const lines = new Set(match[2]!.split(/\r?\n/))
  const kept = legacy ? facts.filter(f => lines.has('- ' + plain(f.text))) : facts
  const eol = match[1]!.includes('\r') ? '\r\n' : '\n'
  const replacement = learnedLines(kept).replaceAll('\n', eol)
  return { markdown: markdown.replace(block, () => match[1] + replacement), ids: kept.map(f => f.id) }
}

function schedule(home: string, at: string) {
  const day = localDay(at)
  // A reminder can lead by 24 hours, even across a 23-hour local day.
  const items = readPlugin<Item[]>(home, manifest, 'planner.list', { from: day, to: localDay(at, 2) }) ?? []
  const lines: string[] = []
  for (const item of items) {
    if (item.done) continue
    const title = plain(item.title)
    if (item.kind === 'event' && item.day === day) lines.push(`${item.time} · ${title}`)
    if (item.reminder === null) continue
    const due = Date.parse(item.day + 'T' + item.time) - item.reminder * 60_000
    if (localDay(due) !== day) continue
    const when = item.day === day ? '' : ` (${displayDate(item.day, day)} at ${item.time})`
    lines.push(`${new Date(due).toTimeString().slice(0, 5)} · Reminder · ${title}${when}`)
  }
  return bullets(lines.sort(), 'Planner has nothing yet for today.', 'Planner')
}

function todos(home: string) {
  const items = readPlugin<Item[]>(home, manifest, 'planner.search', { query: '' }) ?? []
  return items.filter(item => item.kind === 'todo' && !item.done && item.day)
}

export function makePage(home: string, at: string, sections: Section[], ownPending: number) {
  const day = localDay(at)
  const learned = sections.includes('learned')
  const memory = learned || sections.includes('approvals') ? memoryDigest(home, at, learned && localDay(at, -1)) : undefined
  const page = [`# Daily brief · ${displayDate(day)}`]
  for (const section of sections) {
    page.push('## ' + labels[section])
    switch (section) {
      case 'today':
        page.push(schedule(home, at))
        break
      case 'todos': {
        const due = todos(home).filter(item => item.day <= day).map(item => {
          const date = item.day === day ? 'Due today' : 'Overdue · ' + displayDate(item.day, day)
          return [date, item.time, plain(item.title)].filter(Boolean).join(' · ')
        })
        page.push(bullets(due, sections.includes('today') ? 'Nothing due or overdue.' : 'Planner has nothing due or overdue yet.', 'Planner'))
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
      case 'learned':
        page.push(learnedLines(memory!.learned))
    }
  }
  return { markdown: page.join('\n\n') + '\n', ids: memory?.learned.map(f => f.id) ?? [] }
}
