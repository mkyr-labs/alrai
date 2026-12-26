import { existsSync, readFileSync, readdirSync } from 'node:fs'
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

export type Page = Item & { header: string }

export function readPage(home: string, input: string): Page | undefined {
  const addr = mapPath(input)
  const file = pageFile(addr)
  const path = pathIn(home, file)
  if (!existsSync(path)) return
  const raw = readFileSync(path, 'utf8')
  const header = raw.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0] ?? ''
  if (raw.startsWith('---') && !header) throw new Error('Check the header of ' + file)
  const text = raw.slice(header.length)
  const title = header.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? label(addr).split(' → ').at(-1)!
  const links: string[] = JSON.parse(header.match(/^links:[ \t]*(.+)$/m)?.[1] ?? '[]')
  if (!Array.isArray(links) || links.some(v => typeof v !== 'string')) throw new Error('Check links in ' + file)
  for (const match of text.matchAll(/\[\[([a-z][a-z0-9-]*:[\p{L}\p{N}_/-]+)\]\]/gu)) links.push(match[1]!)
  if (addr.includes('/')) links.push(addr.slice(0, addr.lastIndexOf('/')))
  return { address: addr, title, file, text, header, links: [...new Set(links.map(address))] }
}

export function pages(home: string): Page[] {
  const result: Page[] = []
  function scan(dir: string, prefix: string) {
    for (const entry of readdirSync(pathIn(home, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) scan(dir + '/' + entry.name, prefix + entry.name + '/')
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        const input = prefix + entry.name.slice(0, -3)
        if (mapPath(input) !== 'map:' + input) throw new Error('Use lower-case Map filenames with hyphens: ' + input)
        result.push(readPage(home, input)!)
      }
    }
  }
  if (existsSync(pathIn(home, 'map'))) scan('map', '')
  return result
}

// Only the user's Map commands and explicit suggestion acceptance call this.
export function writePage(home: string, input: string, text: string, links?: string[]) {
  const addr = mapPath(input)
  const parts = addr.slice(4).split('/')
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/')
    if (!readPage(home, parent)) writePage(home, parent, '')
  }
  const old = readPage(home, addr)
  let header = old?.header || `---\ntitle: ${label(parts.at(-1)!)}\nlinks: []\n---\n`
  if (links) {
    const line = 'links: ' + JSON.stringify(links.map(address))
    header = /^links:/m.test(header) ? header.replace(/^links:.*$/m, line) : header.replace(/^---\r?\n/, '---\n' + line + '\n')
  }
  save(pathIn(home, pageFile(addr)), header + (header.endsWith('\n') ? '' : '\n') + text)
  return readPage(home, addr)!
}
