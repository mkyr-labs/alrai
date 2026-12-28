import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { id, now, pathIn } from '@alrai/kit'
import { decode, encode } from './encoding.ts'

export type Note = {
  id: string, file: string, version: string, title: string, tags: string[],
  created: string | null, pinned: boolean, archived: boolean, trash: boolean, text: string, problem?: string, unreadable?: boolean
}
export type Summary = Omit<Note, 'text'> & { preview: string, detail: string }
export type Change =
  | { command: 'add', title: string, text?: string, tags?: string[] }
  | { command: 'edit', id: string, version: string, title?: string, text?: string, tags?: string[] }
  | { command: 'append', id: string, version: string, text: string }
  | ({ id: string, version?: string } & (
    | { command: 'tag', tag: string, remove?: boolean }
    | { command: 'pin', pinned?: boolean }
    | { command: 'archive', archived?: boolean }
    | { command: 'delete' | 'restore' }
  ))

// Strip formatting before shortening a preview so a cut inside a link
// doesn't expose half of its address. Keep lines for edit comparisons.
export function plainLines(text: string) {
  return text.split(/\r?\n/).map(line => {
    const value = line.trim()
    if (/^[-=]{3,}$/.test(value) || (value.includes('|') && /^[ \t:|-]+$/.test(value))) return ''
    return value.replace(/^(?:#{1,6}|[-*+>]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
      .replace(/!?\[([^[\]]*)\]\([^)]*(?:\)|$)/g, '$1')
      .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '$1')
      .replace(/[\x60*~]|_{2}/g, '').replace(/^\||\|$/g, '').replace(/\|/g, ' · ').replace(/\s+/g, ' ').trim()
  }).join('\n')
}

export function summary({ text, ...note }: Note): Summary {
  // Quick capture uses the first nonblank line as the title but keeps it in the file.
  const body = text.trimStart()
  const end = body.indexOf('\n')
  const first = end === -1 ? body : body.slice(0, end)
  const start = first.trimEnd().replaceAll('\t', ' ') === note.title ? first.length : 0
  const preview = plainLines(body.slice(start, start + 600)).replace(/\s+/g, ' ').trim().slice(0, 120)
  return { ...note, preview, detail: preview }
}

export function label(value: string) {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value))
    throw new Error('Use a title or tag on one line.')
  return value.trim()
}

function tags(values: string[]) {
  if (!Array.isArray(values)) throw new Error('Give the tags as a list.')
  const names = values.map(label)
  return names.filter((tag, i) => names.findIndex(t => t.toLowerCase() === tag.toLowerCase()) === i)
}

function headerTags(value = '') {
  // Keep quoted JSON tags intact, including tags with commas.
  if (value.startsWith('[') && value.includes('"')) return tags(JSON.parse(value))
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1).trim()
  if (/[\[\]"]/.test(value)) throw new Error()
  return value ? tags(value.split(',')) : []
}

export function folder(trash: boolean) {
  return trash ? 'notes/.trash' : 'notes'
}

export function filename(key: string, trash: boolean) {
  if (typeof key !== 'string' || !key || /[\\/:*?"<>|\u0000-\u001f]/.test(key) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(key))
    throw new Error('Use a note ID from the list.')
  return folder(trash) + '/' + key + '.md'
}

function version(raw: Buffer) {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

export class NoteChanged extends Error {
  constructor(message = 'This note changed. Read it again and use the new version.') { super(message) }
}

export function unreadable(key: string, trash: boolean, created: string | null, version = ''): Note {
  return {
    id: key, file: filename(key, trash), title: key + '.md', created, version, trash,
    text: '', tags: [], pinned: false, archived: false, unreadable: true,
    problem: 'Couldn’t read this file. Open it in a text editor and save it as UTF-8.',
  }
}

export function open(home: string, key: string, trash = false) {
  const path = pathIn(home, filename(key, trash))
  if (!existsSync(path)) throw new NoteChanged(trash ? 'That note is not in the trash.' : 'Note missing. Check the list or trash.')
  return readMarkdown(path, key, trash)
}

// Both callers check the path for links before reading. Keep the original
// header (including any extra fields) for later edits.
export function readMarkdown(path: string, key: string, trash: boolean, modified?: string) {
  const file = filename(key, trash)
  const fileDate = () => modified ?? statSync(path, { bigint: true }).mtime.toISOString()
  const bytes = readFileSync(path)
  const stamp = version(bytes)
  let decoded
  try { decoded = decode(bytes) }
  catch { return { note: unreadable(key, trash, fileDate(), stamp), header: '' } }
  const { text: body, encoding } = decoded
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)
  const header = match?.[1] ?? ''
  const text = body.slice(match?.[0].length ?? 0)
  const newline = body.includes('\r\n') ? '\r\n' : '\n'
  const base = { id: key, file, version: stamp, trash, text }
  let note: Note
  try {
    if (!match && /^---(?:\r?\n|$)/.test(body)) throw new Error()
    const fields = new Map<string, string>()
    for (const line of header.split(/\r?\n/)) {
      const field = /^(title|tags|created|pinned|archived):[ \t]*(.*)$/.exec(line)
      if (!field) continue
      if (fields.has(field[1]!)) throw new Error()
      fields.set(field[1]!, field[2]!.trim())
    }
    const title = fields.get('title') ?? key
    const created = fields.get('created')
    if (created !== undefined && !Number.isFinite(Date.parse(created))) throw new Error()
    const pinned = JSON.parse(fields.get('pinned') ?? 'false')
    const archived = JSON.parse(fields.get('archived') ?? 'false')
    if (typeof pinned !== 'boolean' || typeof archived !== 'boolean') throw new Error()
    note = {
      ...base, pinned, archived,
      title: label(title.startsWith('"') ? JSON.parse(title) : title),
      tags: headerTags(fields.get('tags')),
      created: created ? new Date(created).toISOString() : fileDate(),
    }
  } catch {
    note = {
      ...base, title: key + '.md', tags: [], created: fileDate(), pinned: false, archived: false,
      problem: 'Check the header in ' + file + '. Use a title, tags like ["ideas"], an ISO creation time and true or false for pinned and archived.',
    }
  }
  return { note, encoding, newline, header }
}

export function prepare(home: string, change: Change) {
  const source = change.command === 'add' ? undefined : open(home, change.id, change.command === 'restore')
  const before = source?.note
  if (change.command !== 'add' && (change.version !== undefined || change.command === 'edit' || change.command === 'append')
    && change.version !== before?.version) throw new NoteChanged()
  if (before?.problem && change.command !== 'delete' && change.command !== 'restore') throw new Error(before.problem)

  const newline = source?.newline ?? '\n'
  const note: Note = before ? { ...before } : {
    id: '', file: '', version: '', title: '', text: '', tags: [],
    created: now(home), pinned: false, archived: false, trash: false,
  }
  switch (change.command) {
    case 'add': {
      note.title = label(change.title)
      note.text = change.text ?? ''
      note.tags = tags(change.tags ?? [])
      const stem = [...note.title.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')].slice(0, 48)
        .join('').replace(/^-|-$/g, '') || 'note'
      note.id = stem + '-' + id('').slice(0, 10)
      break
    }
    case 'edit':
      if (change.title === undefined && change.text === undefined && change.tags === undefined)
        throw new Error('Give a new title, text or tags.')
      if (change.title !== undefined) note.title = label(change.title)
      if (change.text !== undefined) note.text = change.text
      if (change.tags !== undefined) note.tags = tags(change.tags)
      break
    case 'append':
      if (typeof change.text !== 'string' || !change.text.trim()) throw new Error('Give the text to append.')
      if (note.text && !note.text.endsWith('\n')) note.text += newline
      note.text += change.text
      break
    case 'tag': {
      const tag = label(change.tag)
      note.tags = change.remove ? note.tags.filter(t => t.toLowerCase() !== tag.toLowerCase()) : tags([...note.tags, tag])
      break
    }
    case 'pin': note.pinned = change.pinned ?? true; break
    case 'archive': note.archived = change.archived ?? true; break
    case 'delete':
    case 'restore':
      note.trash = change.command === 'delete'
      note.file = filename(note.id, note.trash)
      return { before, note }
    default: throw new Error('Unknown Notes change.')
  }
  if (typeof note.text !== 'string' || note.text.includes('\0')) throw new Error('Give the note text as plain Markdown.')
  note.file = filename(note.id, false)
  const lines = source?.header ? source.header.split(/\r?\n/) : []
  const fields = { title: JSON.stringify(note.title), tags: JSON.stringify(note.tags),
    created: note.created, pinned: note.pinned, archived: note.archived }
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) continue
    const i = lines.findIndex(line => line.startsWith(key + ':'))
    const line = key + ': ' + value
    if (i < 0) lines.push(line)
    else lines[i] = line
  }
  const raw = encode(['---', ...lines, '---', note.text].join(newline), source?.encoding)
  note.version = version(raw)
  return { before, note, raw }
}
