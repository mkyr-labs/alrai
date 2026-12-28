import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { discover, type Manifest } from '@alrai/assistant/plugins'

// Node's equivalent of the hub's Vite globs. Only load code shipped alongside
// the CLI, never a path from a command, a manifest or the member's data.
export function bundled(home: string) {
  const root = new URL('../plugins/', import.meta.url)
  const manifests: Record<string, Manifest> = {}
  const engines: Record<string, () => Promise<Record<string, unknown>>> = {}
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^[a-z][a-z0-9-]*$/.test(dir.name)) continue
    const manifest = new URL(dir.name + '/plugin.json', root)
    if (!existsSync(manifest)) continue
    const entry = new URL('index.ts', manifest)
    manifests[manifest.href] = JSON.parse(readFileSync(manifest, 'utf8'))
    if (existsSync(entry)) engines[entry.href] = () => import(entry.href)
  }
  return discover(home, manifests, engines)
}
