import { localDay, readPlugin } from '@alrai/kit'
import { memoryDigest } from '@alrai/memory'
import manifest from '../plugin.json' with { type: 'json' }

export type Item = {
  id: string, kind: 'todo' | 'event', day: string, time: string, title: string, done: boolean, doneOn?: string, reminder: number | null,
}

function validDay(day: string) {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && localDay(day + 'T12:00:00') === day
}

function validItem(item: Item) {
  if (!item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' || !item.title.trim()) return false
  if (item.kind !== 'event' && item.kind !== 'todo') return false
  if (typeof item.done !== 'boolean' || (item.doneOn !== undefined && !validDay(item.doneOn))) return false
  if (item.day === '') return item.kind === 'todo' && item.time === '' && item.reminder === null
  if (!validDay(item.day) || typeof item.time !== 'string') return false
  if (!item.time) return item.kind === 'todo' && item.reminder === null
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) return false
  return item.reminder === null || (Number.isInteger(item.reminder) && item.reminder >= 0 && item.reminder <= 1440)
}

// The kit returns undefined for an uninstalled plugin. Null means the
// command was available but its result cannot be trusted.
export function plannerItems(home: string, command: 'list' | 'view' | 'search', args = {}): Item[] | undefined | null {
  try {
    const result = readPlugin(home, manifest, 'planner.' + command, args)
    if (result === undefined) return
    const rows = command === 'view' ? (result as { todos?: unknown } | null)?.todos : result
    if (!Array.isArray(rows)) return null
    for (const item of rows) {
      if (!validItem(item) || (command === 'view' && item.kind !== 'todo')) return null
    }
    return rows
  } catch { return null }
}

export function readMemory(home: string, at: string, source: string | string[] | false) {
  try {
    const digest = memoryDigest(home, at, source)
    if (Number.isSafeInteger(digest.pending) && digest.pending >= 0 &&
        digest.learned.every(f => typeof f.id === 'string' && typeof f.text === 'string') &&
        digest.forgotten.every(id => typeof id === 'string')) return digest
  } catch { /* Without a Forget record, leave saved facts alone. */ }
}

export const memoryError = "Couldn't read Alrai's memory."

export function approvals(home: string, own: number, memory: number | undefined) {
  let count = own + (memory ?? 0)
  const lines = memory === undefined ? [memoryError] : []
  for (const name of manifest.reads.filter(name => name.endsWith('.pending'))) {
    try {
      const requests = readPlugin(home, manifest, name)
      if (requests === undefined) continue
      if (Array.isArray(requests) && requests.every(r => typeof r?.id === 'string' && typeof r.summary === 'string')) {
        count += requests.length
        continue
      }
    } catch { /* Keep counting the other queues. */ }
    const plugin = name[0]!.toUpperCase() + name.slice(1, name.indexOf('.'))
    lines.push(`Couldn't read ${plugin}.`)
  }
  if (count) lines.unshift(count === 1 ? '1 change is waiting for your OK.' : `${count} changes are waiting for your OK.`)
  return lines.join('\n') || 'Nothing needs your OK.'
}
