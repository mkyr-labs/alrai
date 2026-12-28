import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { discover, type Manifest } from '@alrai/assistant/plugins'

// Node's equivalent of the hub's Vite globs. Only load code shipped alongside
// the CLI, never a path from a command, a manifest or the member's data.
const root = new URL('../plugins/', import.meta.url)
export const installed = readdirSync(root, { withFileTypes: true })
  .filter(dir => dir.isDirectory() && /^[a-z][a-z0-9-]*$/.test(dir.name))
  .map(dir => dir.name).filter(id => existsSync(new URL(id + '/plugin.json', root)))

export function bundled(home: string) {
  const manifests: Record<string, Manifest> = {}
  const engines: Record<string, () => Promise<Record<string, unknown>>> = {}
  for (const id of installed) {
    const manifest = new URL(id + '/plugin.json', root)
    const entry = new URL('index.ts', manifest)
    manifests[manifest.href] = JSON.parse(readFileSync(manifest, 'utf8'))
    if (existsSync(entry)) engines[entry.href] = () => import(entry.href)
  }
  return discover(home, manifests, engines)
}
