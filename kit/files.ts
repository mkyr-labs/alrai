import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const documents = join(homedir(), 'Documents', 'Alrai')

export function dataHome() {
  const home = resolve(process.env.ALRAI_HOME || documents)
  if (process.env.ALRAI_NOW && !relative(documents, home)) throw new Error('Choose a separate ALRAI_HOME for simulated time.')
  return home
}

// Never follow a link out of a data folder when opening a page, log or database.
export function pathIn(home: string, file: string) {
  let path = home
  for (const part of file.split(/[\\/]/)) {
    if (!part || part === '.' || part === '..' || part.includes(':')) throw new Error('Invalid data path.')
    path = join(path, part)
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Linked files are not supported: ' + file)
  }
  return path
}

export function save(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, text, { flag: 'wx', flush: true })
    renameSync(tmp, path)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}

function timestamp(iso: string) {
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))?$/.test(iso)
      || !Number.isFinite(Date.parse(iso)) || new Date(iso.slice(0, 10)).toISOString().slice(0, 10) !== iso.slice(0, 10)) {
    throw new Error('Use an ISO date or time with a zone, such as 2026-01-09T12:00:00Z.')
  }
  return new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toISOString()
}

// Keep instants in UTC. Compare calendar days in the member's time zone, including DST.
export function localDay(at: string | number, offset = 0) {
  const date = new Date(at)
  if (offset) date.setDate(date.getDate() + offset)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function now(home = dataHome()) {
  const path = pathIn(home, '.clock')
  const iso = process.env.ALRAI_NOW || (existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined)
  return iso === undefined ? new Date().toISOString() : timestamp(iso)
}

export function setClock(home: string, iso: string) {
  if (!relative(documents, home)) throw new Error('Choose a separate ALRAI_HOME for simulated time.')
  if (process.env.ALRAI_NOW) throw new Error('Unset ALRAI_NOW before setting the saved clock.')
  const path = pathIn(home, '.clock')
  if (iso === 'reset') {
    if (existsSync(path)) unlinkSync(path)
  } else save(path, timestamp(iso))
}

export function database(home: string, file: string) {
  const path = pathIn(home, file)
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function id(prefix: string) {
  return prefix + randomUUID().replaceAll('-', '')
}

export function address(value: string) {
  if (!/^[a-z][a-z0-9-]*:[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u.test(value)) throw new Error('Invalid address: ' + value)
  return value
}
