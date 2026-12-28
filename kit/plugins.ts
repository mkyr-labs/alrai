import { createRequire } from 'node:module'
import { AsyncLocalStorage } from 'node:async_hooks'

const load = createRequire(import.meta.url)
type Reader = (name: string, args: object) => unknown
const readers = new AsyncLocalStorage<Reader>()

// Each engine call gets its own reader, including across awaits and nested
// calls. A bundled caller never falls back to resolving workspace packages.
export function withPluginReader<T>(read: Reader, run: () => T): T {
  return readers.run(read, run)
}

// Missing plugins and commands that don't opt into reads supply no data.
export function readPlugin<T>(home: string, caller: { reads: string[] }, name: string, args: object = {}): T | undefined {
  const match = /^([a-z][a-z0-9-]*)\.([a-z][a-zA-Z0-9-]*)$/.exec(name)
  if (!match || !caller.reads.includes(name)) throw new Error('This plugin cannot read ' + name + '.')
  const read = readers.getStore()
  if (read) return read(name, args) as T | undefined
  const id = match[1]!, command = match[2]!
  const pkg = '@alrai/' + id
  let manifest
  try { manifest = load(pkg + '/manifest') }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'MODULE_NOT_FOUND' || code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return
    throw error
  }
  const spec = manifest.commands?.[command]
  if (manifest.id !== id || spec?.readOnly !== true || spec.requiresApproval !== false) return
  const plugin = load(pkg)
  return (plugin[id] ?? plugin.default)(home, { ...args, command })
}
