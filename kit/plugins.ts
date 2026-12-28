import { createRequire } from 'node:module'

const load = createRequire(import.meta.url)

// Missing plugins and commands that don't opt into reads supply no data.
export function readPlugin<T>(home: string, caller: { reads: string[] }, name: string, args: object = {}): T | undefined {
  const match = /^([a-z][a-z0-9-]*)\.([a-z][a-zA-Z0-9-]*)$/.exec(name)
  if (!match || !caller.reads.includes(name)) throw new Error('This plugin cannot read ' + name + '.')
  const [, id, command] = match as [string, string, string]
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
