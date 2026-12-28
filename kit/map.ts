import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { address, pathIn, save } from './files.ts'
import type { Item } from './lookup.ts'

export function mapPath(input: string) {
  const path = input.replace(/^map:/, '').normalize('NFC').toLowerCase().trim().replaceAll(/\s+/g, '-')
  const parts = path.split('/')
  if (parts.length > 4 || parts.some(p => p.length > 64 || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(p))) {
    throw new Error('Use one main field and at most three sublevels with valid file names.')
  }
  return address('map:' + path)
}

export function label(path: string) {
  return path.replace(/^map:/, '').split('/').map(s => s.replaceAll('-', ' ').replace(/^./u, c => c.toUpperCase())).join(' → ')
}

function pageFile(path: string) {
  return 'map/' + mapPath(path).slice(4) + '.md'
}

export type Page = Item & { header: string, modified: number }

// Explicit links can be edited separately from inline mentions and the automatic parent.
export function headerLinks(header: string): string[] {
  const listed = JSON.parse(header.match(/^links:[ \t]*(.*)$/m)?.[1] ?? '[]')
  if (!Array.isArray(listed) || listed.some(v => typeof v !== 'string')) throw new Error('Invalid links.')
  return listed.map(address)
}

function headerOf(raw: string, file: string) {
  const header = raw.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0] ?? ''
  if (/^\uFEFF?---(?:\r?\n|$)/.test(raw) && !header) throw new Error('Check the header of ' + file)
  return header
}

function parsePage(addr: string, raw: string) {
  const file = pageFile(addr)
  const header = headerOf(raw, file)
  const text = raw.slice(header.length)
  const title = header.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? label(addr).split(' → ').at(-1)!
  const links: string[] = []
  try {
    for (const link of headerLinks(header)) links.push(link)
    for (const match of text.matchAll(/\[\[([a-z][a-z0-9-]*:[^\]\r\n]*)\]\]/gu)) links.push(address(match[1]!))
  } catch {
    throw new Error('Check the addresses and links in ' + file)
  }
  if (addr.includes('/')) links.push(addr.slice(0, addr.lastIndexOf('/')))
  return { address: addr, title, file, text, header, links: [...new Set(links)] }
}

export function readPage(home: string, input: string): Page | undefined {
  const addr = mapPath(input)
  const path = pathIn(home, pageFile(addr))
  if (!existsSync(path)) return
  return { ...parsePage(addr, readFileSync(path, 'utf8')), modified: statSync(path).mtimeMs }
}

export function pages(home: string, warn = console.warn): Page[] {
  const result: Page[] = []
  function scan(dir: string, prefix: string) {
    for (const entry of readdirSync(pathIn(home, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) scan(dir + '/' + entry.name, prefix + entry.name + '/')
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        const input = prefix + entry.name.slice(0, -3)
        try {
          if (mapPath(input) !== 'map:' + input) throw new Error()
          const page = readPage(home, input)
          if (page) result.push(page)
        } catch {
          warn(`Skipped map/${input}.md. Check the lower-case filename, header and links.`)
        }
      }
    }
  }
  if (existsSync(pathIn(home, 'map'))) scan('map', '')
  return result
}

// Only the user's Map commands, approved cards and explicit Forget call this.
export function writePage(home: string, input: string, text: string, links?: string[], title?: string) {
  const addr = mapPath(input)
  const parts = addr.slice(4).split('/')
  const file = pageFile(addr)
  const path = pathIn(home, file)
  const old = existsSync(path) ? headerOf(readFileSync(path, 'utf8'), file) : ''
  // An address loses case. Recover it from the member's original spelling
  // or a matching name at the start of the page, never overwrite a title.
  const name = label(parts.at(-1)!)
  const rawName = input.replace(/^map:/, '').split('/').at(-1)!.trim().replaceAll('-', ' ')
  const body = text.trimStart()
  const initial = /\p{L}/u.test(body[name.length] ?? '') ? '' : body.slice(0, name.length)
  const candidate = [rawName, initial].find(s => s.toLowerCase() === name.toLowerCase() && s !== s.toLowerCase())
  let header = old || `---\ntitle: ${candidate ?? name}\nlinks: []\n---\n`
  // Titles can change without moving the file or breaking links and fact addresses.
  if (title !== undefined) {
    if (!title.trim() || /[\r\n]/.test(title)) throw new Error('Use a name on one line.')
    const line = 'title: ' + title.trim()
    header = /^title:/m.test(header) ? header.replace(/^title:.*$/m, () => line)
      : header.replace(/^(\uFEFF?---\r?\n)/, start => start + line + '\n')
  }
  if (links) {
    const line = 'links: ' + JSON.stringify(links.map(address))
    header = /^links:/m.test(header) ? header.replace(/^links:.*$/m, line) : header.replace(/^---\r?\n/, '---\n' + line + '\n')
  }
  const raw = header + (header.endsWith('\n') ? '' : '\n') + text
  const parsed = parsePage(addr, raw)
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/')
    if (!existsSync(pathIn(home, pageFile(parent)))) writePage(home, parent, '')
  }
  save(path, raw)
  return { ...parsed, modified: statSync(path).mtimeMs }
}

export function removeLeaf(home: string, input: string) {
  const file = pageFile(input)
  const dir = pathIn(home, file.slice(0, -3))
  // Even an unreadable or malformed child must prevent removal of its parent.
  function hasFiles(folder: string): boolean {
    return readdirSync(pathIn(home, folder), { withFileTypes: true })
      .some(entry => !entry.isDirectory() || hasFiles(folder + '/' + entry.name))
  }
  if (existsSync(dir) && hasFiles(file.slice(0, -3))) throw new Error('Remove the branches inside this page first.')
  unlinkSync(pathIn(home, file))
}
