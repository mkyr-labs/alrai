import { hash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { basename } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { database, id, localDay, now, pathIn, save, transaction } from '@alrai/kit'
import { commonPlatforms, date, summary, type Change, type Format, type List, type Piece, type Request, type Script } from '../content.ts'

const file = 'content/content.sqlite'
const missing = 'That idea or piece is missing. Check the ID and try again.'
const stale = 'This piece has changed. Read the latest version and try again.'
class PastDayError extends Error {}

export function readContent<T>(home: string, run: (store?: Store) => T) {
  const path = pathIn(home, file)
  if (!existsSync(path)) return run()
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=5000')
    return run(new Store(db, home))
  } finally { db.close() }
}

export function withContent<T>(home: string, run: (store: Store) => T, purge = false) {
  const db = database(home, file)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS pieces(
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, title TEXT NOT NULL, tag TEXT NOT NULL,
      format TEXT, platform TEXT, stage TEXT NOT NULL, plannedDay TEXT, postedDay TEXT,
      link TEXT, scriptPath TEXT, deletedAt TEXT);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, proposal TEXT NOT NULL);`)
    return transaction(db, () => run(new Store(db, home)), purge)
  } finally { db.close() }
}

function label(value: string, field: string, limit = 50) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit || /[\p{Cc}\p{Cs}]/u.test(value))
    throw new Error(`Enter a ${field} on one line, up to ${limit} characters.`)
  return value.trim()
}

function cleanTag(value: string) {
  return value.trim().replace(/^[#\s]+/, '')
}

function format(value: Format) {
  if (!['post', 'short-video', 'long-video', 'thread'].includes(value))
    throw new Error('Choose a format from post, short-video, long-video or thread.')
  return value
}

function scriptName(piece: Piece) {
  const words = piece.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')
  const slug = Array.from(words).slice(0, 60).join('').replace(/^-|-$/g, '')
  return 'content/scripts/' + (slug || 'script') + '-' + piece.id + '.md'
}

function scriptFile(home: string, piece: Piece) {
  if (!piece.scriptPath) throw new Error('Develop this idea before writing a script.')
  // The original title can change. Keep the saved filename tied to the same piece.
  const match = /^content\/scripts\/[\p{L}\p{N}-]+-([a-z0-9]+)\.md$/u.exec(piece.scriptPath)
  if (match?.[1] !== piece.id) throw new Error('Check the script filename for this piece.')
  return pathIn(home, piece.scriptPath)
}

export function readDraft(path: string) {
  const data = readFileSync(path)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch {
    throw new Error('Save the script as UTF-8 text and try again.')
  }
}

const archive = 'content/scripts/previous'
const prefix = (scriptPath: string) => basename(scriptPath, '.md') + '-v'

function drafts(home: string, scriptPath: string) {
  const directory = pathIn(home, archive)
  if (!existsSync(directory)) return []
  const start = prefix(scriptPath)
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isFile() || !entry.name.startsWith(start)) return []
    const version = Number(entry.name.slice(start.length, -3))
    if (!Number.isSafeInteger(version) || version < 1 || entry.name !== start + version + '.md') return []
    return [{ version, path: pathIn(home, archive + '/' + entry.name) }]
  })
}

function keepDraft(home: string, previous: Script, version: number) {
  const copy = `${archive}/${prefix(previous.scriptPath)}${version}.md`
  const path = pathIn(home, copy)
  // A retry after an interrupted save may already have this copy.
  if (!existsSync(path)) {
    save(path, previous.text)
    const saved = new Date(now(home))
    utimesSync(path, saved, saved)
  } else if (readDraft(path) !== previous.text)
    throw new Error('A different draft already exists at ' + copy + '. Move it before saving again.')
  return copy
}

export function list(input: List, store?: Store) {
  const rows = store?.rows(input.command) ?? []
  if (input.command === 'trash') return rows
  if (input.command === 'ideas') {
    if (input.tag === undefined) return rows
    const tag = cleanTag(label(input.tag, 'tag')).toLowerCase()
    return rows.filter(p => p.tag.toLowerCase() === tag)
  }
  const { stage, platform } = input
  if (stage !== undefined && !['scripting', 'ready', 'scheduled', 'posted'].includes(stage))
    throw new Error('Choose scripting, ready, scheduled or posted.')
  const filter = platform === undefined ? undefined : label(platform, 'platform').toLowerCase()
  return rows.filter(p => (!filter || p.platform?.toLowerCase() === filter) && (!stage || p.stage === stage))
}

class Store {
  private db
  private home
  private names?: Map<string, string>

  constructor(db: DatabaseSync, home: string) {
    this.db = db
    this.home = home
  }

  // Use one spelling even for older pieces. Custom platforms keep their first spelling.
  platforms() {
    if (!this.names) {
      const names = new Map(commonPlatforms.map(name => [name.toLowerCase(), name]))
      const rows = this.db.prepare('SELECT platform FROM pieces WHERE platform IS NOT NULL GROUP BY platform ORDER BY min(rowid)').all()
      for (const { platform } of rows) {
        const name = String(platform)
        if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
      }
      this.names = names
    }
    return this.names
  }

  private platform(value: string) {
    const name = label(value, 'platform')
    return this.platforms().get(name.toLowerCase()) ?? name
  }

  rows(command: List['command']) {
    const rows = command === 'trash'
      ? this.db.prepare('SELECT * FROM pieces WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC').all()
      : this.db.prepare("SELECT * FROM pieces WHERE deletedAt IS NULL AND (stage='idea')=? ORDER BY rowid DESC")
        .all(Number(command === 'ideas'))
    return rows.map(row => this.normalize(row as Piece))
  }

  private normalize(piece: Piece): Piece {
    return { ...piece, tag: cleanTag(piece.tag), platform: piece.platform ? this.platform(piece.platform) : null }
  }

  get(key: string, deleted = false) {
    if (typeof key !== 'string' || !key) throw new Error(missing)
    const item = this.db.prepare('SELECT * FROM pieces WHERE id=?').get(key) as Piece | undefined
    if (!item || !!item.deletedAt !== deleted) throw new Error(deleted ? 'That item is not in the trash.' : missing)
    return this.normalize(item)
  }

  script(piece: Piece): Script {
    const path = scriptFile(this.home, piece)
    if (!existsSync(path)) throw new Error('Script missing. Put it back at ' + piece.scriptPath + ' and try again.')
    const text = readDraft(path)
    // An editor can change the file without touching the database, even with a frozen clock.
    const version = piece.version + '-' + hash('sha256', text, 'hex').slice(0, 24)
    return { id: piece.id, title: piece.title, scriptPath: piece.scriptPath!, text, version }
  }

  history(piece: Piece, version?: number) {
    const current = this.script(piece)
    const versions = drafts(this.home, current.scriptPath).map(({ version, path }) =>
      ({ version, at: statSync(path).mtime.toISOString() }))
    versions.sort((a, b) => b.version - a.version)
    if (version === undefined) return { current, versions }
    if (!versions.some(v => v.version === version)) throw new Error('That draft is no longer available. Choose another version.')
    return { current, versions, previous: readDraft(pathIn(this.home, archive + '/' + prefix(current.scriptPath) + version + '.md')) }
  }

  purge(key: string, version?: number) {
    const piece = this.db.prepare('SELECT * FROM pieces WHERE id=? AND deletedAt IS NOT NULL')
      .get(key) as Piece | undefined
    if (!piece) throw new Error('Move it to Trash first.')
    if (version !== undefined && version !== piece.version) throw new Error(stale)
    // Validate every path before deleting anything. A member can remove scripts by hand.
    const files: string[] = []
    if (piece.scriptPath) {
      const current = scriptFile(this.home, piece)
      for (const draft of drafts(this.home, piece.scriptPath)) files.push(draft.path)
      if (existsSync(current)) {
        if (!statSync(current).isFile()) throw new Error('Check the script filename for this piece.')
        files.push(current)
      }
    }
    this.db.prepare("DELETE FROM requests WHERE json_extract(proposal,'$.change.id')=?").run(key)
    this.db.prepare('DELETE FROM pieces WHERE id=? AND version=? AND deletedAt IS NOT NULL').run(key, piece.version)
    // A locked script or draft must stop the whole purge before any unlink.
    const staged = new Map<string, string>()
    try {
      for (const path of files) {
        const temp = path + '.' + id('') + '.tmp'
        renameSync(path, temp)
        staged.set(path, temp)
      }
      for (const temp of staged.values()) unlinkSync(temp)
    } catch {
      for (const [path, temp] of staged) {
        if (existsSync(temp) && !existsSync(path)) renameSync(temp, path)
      }
      throw new Error('Couldn’t remove the script and drafts. Close any open files and try again.')
    }
    return { purged: key }
  }

  private preview(change: Change, reviewDay?: string) {
    if (change.command === 'idea') {
      const title = label(change.title, 'title', 200)
      const tag = change.tag === undefined ? '' : cleanTag(label(change.tag, 'tag'))
      const after: Piece = { id: id('c').slice(0, 13), version: 1, title, tag, stage: 'idea',
        format: null, platform: null, plannedDay: null, postedDay: null, link: null, scriptPath: null, deletedAt: null }
      return { change, after }
    }

    const before = this.get(change.id, change.command === 'restore')
    const after = { ...before, version: before.version + 1 }
    if (change.command === 'script-write' || change.command === 'copy') {
      const previous = this.script(before)
      if (previous.version !== change.version)
        throw new Error('The script or piece changed. Read the latest script before saving again.')
      if (change.command === 'copy') {
        const platform = this.platform(change.platform)
        if (platform === before.platform) throw new Error('Choose a different platform for the copy.')
        const copy: Piece = { ...before, id: id('c').slice(0, 13), version: 1, platform,
          stage: before.stage === 'scripting' ? 'scripting' : 'ready', plannedDay: null, postedDay: null, link: null }
        copy.scriptPath = scriptName(copy)
        if (existsSync(scriptFile(this.home, copy))) throw new Error('This script name is already in use. Try again.')
        return { change, before, after: copy, previous }
      }
      if (typeof change.text !== 'string' || !change.text.trim() || /[\p{Cs}\0]/u.test(change.text))
        throw new Error('Write some text for your script.')
      return { change, before, after, previous }
    }

    if (change.version !== undefined && before.version !== change.version) throw new Error(stale)
    switch (change.command) {
      case 'delete':
        after.deletedAt = now(this.home)
        break
      case 'restore':
        after.deletedAt = null
        break
      case 'edit':
        if (before.stage === 'idea' && (change.format !== undefined || change.platform !== undefined))
          throw new Error('Develop this idea first to choose a format and platform.')
        if (change.title !== undefined) after.title = label(change.title, 'title', 200)
        if (change.tag !== undefined) after.tag = change.tag === '' ? '' : cleanTag(label(change.tag, 'tag'))
        if (change.format !== undefined) after.format = format(change.format)
        if (change.platform !== undefined) after.platform = this.platform(change.platform)
        if (after.title === before.title && after.tag === before.tag && after.format === before.format && after.platform === before.platform)
          throw new Error('Choose at least one detail to change.')
        break
      case 'develop':
        if (before.stage !== 'idea') throw new Error('This idea is already a piece. Use pieces to find it.')
        after.stage = 'scripting'
        after.format = format(change.format)
        after.platform = this.platform(change.platform)
        after.scriptPath = scriptName(after)
        if (existsSync(scriptFile(this.home, after)))
          throw new Error('A script with this name already exists. Move it before developing this idea.')
        break
      case 'stage':
      case 'schedule':
      case 'posted': {
        if (before.stage === 'idea') throw new Error('Develop this idea first to choose a format and platform.')
        if (change.command === 'stage') {
          if (change.stage !== 'scripting' && change.stage !== 'ready')
            throw new Error('Choose scripting or ready. Use schedule for a date or posted for a link.')
          after.stage = change.stage
          after.plannedDay = null
          after.postedDay = null
          after.link = null
        } else if (change.command === 'schedule') {
          if (before.stage === 'posted')
            throw new Error('Move this posted piece back to ready or scripting before scheduling it again.')
          date(change.day)
          if (reviewDay && change.day < reviewDay)
            throw new PastDayError('That day has passed. Pick today or later.')
          after.stage = 'scheduled'
          after.plannedDay = change.day
          if (change.platform !== undefined) after.platform = this.platform(change.platform)
        } else {
          const link = change.link === undefined ? before.link : label(change.link, 'link', 2048)
          if (!link) throw new Error('Provide the full link to the published piece.')
          if (change.link === undefined && change.day === undefined) throw new Error('Choose a posting day or link to correct.')
          const url = URL.parse(link)
          if (!url || !/^https?:\/\/[^/]/i.test(link) || /[\s\\]/.test(link) || url.username || url.password)
            throw new Error('Enter the full http or https link to the published piece.')
          const today = localDay(now(this.home))
          const day = change.day === undefined ? before.postedDay ?? today : change.day
          date(day)
          if (day > today) throw new Error('Choose today or an earlier posting day.')
          after.stage = 'posted'
          after.link = link
          after.postedDay = day
          // Approval may happen on a later local day. Keep the date the member reviewed.
          change = { ...change, day, link }
        }
        break
      }
      default: throw new Error('Unknown Content Studio change.')
    }
    return { change: { ...change, version: before.version }, before, after }
  }

  private check(request: Request) {
    const preview = this.preview(request.change, localDay(now(this.home)))
    if (request.summary !== summary(request.change, preview.before, preview.after, request.requestedDay))
      throw new Error('The details have changed. Review a new request before approving it.')
    return preview
  }

  apply(change: Change, approved?: Request) {
    const { before, after, previous } = approved ? this.check(approved) : this.preview(change)
    if (!before || change.command === 'copy') {
      this.db.prepare('INSERT INTO pieces (id, version, title, tag, stage, format, platform, scriptPath) VALUES (?,1,?,?,?,?,?,?)')
        .run(after.id, after.title, after.tag, after.stage, after.format, after.platform, after.scriptPath)
      if (change.command === 'copy') save(scriptFile(this.home, after), previous!.text)
    } else {
      this.db.prepare(`UPDATE pieces SET version=?, title=?, tag=?, format=?, platform=?, stage=?, plannedDay=?,
        postedDay=?, link=?, scriptPath=?, deletedAt=? WHERE id=?`).run(after.version, after.title, after.tag,
        after.format, after.platform, after.stage, after.plannedDay, after.postedDay, after.link, after.scriptPath,
        after.deletedAt, after.id)
      if (change.command === 'develop') save(scriptFile(this.home, after), '')
      if (change.command === 'script-write') {
        const previousScriptPath = previous?.text ? keepDraft(this.home, previous, before.version) : undefined
        if (this.script(before).version !== change.version) throw new Error(stale)
        save(scriptFile(this.home, after), change.text)
        return previousScriptPath ? { ...after, previousScriptPath } : after
      }
    }
    return after
  }

  propose(input: Change): Request & { reused?: boolean } {
    const requestedDay = localDay(now(this.home))
    const { change, before, after } = this.preview(input, requestedDay)
    const normalized = JSON.parse(JSON.stringify(change))
    const description = summary(change, before, after, requestedDay)
    const existing = this.pending().find(r => r.summary === description && isDeepStrictEqual(r.change, normalized))
    if (existing) return { ...existing, reused: true }
    const request = { id: id('r').slice(0, 13), change, summary: description, requestedDay }
    this.db.prepare('INSERT INTO requests VALUES (?,?)').run(request.id, JSON.stringify(request))
    return request
  }

  pending(): Request[] {
    return this.db.prepare('SELECT proposal FROM requests ORDER BY rowid').all().map(row => {
      const request = JSON.parse(String(row.proposal)) as Request
      try {
        this.check(request)
      } catch (error) {
        if (error instanceof PastDayError) return { ...request, stale: 'That day has passed.' }
        const { command } = request.change
        request.stale = command === 'script-write' || command === 'copy'
          ? 'The script or piece changed or is no longer available.'
          : 'The idea or piece changed after the request.'
      }
      return request
    })
  }

  take(key: string) {
    const row = this.db.prepare('DELETE FROM requests WHERE id=? RETURNING proposal').get(key)
    if (!row) throw new Error('That request is no longer waiting for approval.')
    return JSON.parse(String(row.proposal)) as Request
  }
}
