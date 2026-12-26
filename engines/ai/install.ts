import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, normalize } from 'node:path'
import { promisify } from 'node:util'

type Program = 'claude' | 'codex'
const exec = promisify(execFile)

// An installer can change the user's PATH while Alrai still has its startup copy.
async function userPath(env: NodeJS.ProcessEnv) {
  if (process.platform !== 'win32' || !env.SystemRoot || !isAbsolute(env.SystemRoot)) return ''
  try {
    const { stdout } = await exec(join(env.SystemRoot, 'System32', 'reg.exe'),
      ['query', 'HKCU\\Environment', '/v', 'Path'], { windowsHide: true, timeout: 2000 })
    const value = stdout.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.+)$/im)?.[1] ?? ''
    return value.replace(/%([^%]+)%/g, (original, key) => env[key] ?? original)
  } catch { return '' } // No user PATH or registry access. Still check known locations.
}

function file(path: string) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch { return false }
}

export async function findProgram(name: Program, env = process.env) {
  const windows = process.platform === 'win32'
  const home = windows ? env.USERPROFILE : env.HOME
  const paths = [env.PATH ?? '', await userPath(env)].flatMap(value => value.split(delimiter))
  if (home) paths.push(join(home, '.local', 'bin'))
  if (name === 'codex' && env.CODEX_INSTALL_DIR) paths.push(env.CODEX_INSTALL_DIR)
  if (windows) {
    if (env.LOCALAPPDATA) {
      if (name === 'codex') paths.push(join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'))
      paths.push(join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'))
    }
    if (env.APPDATA) paths.push(join(env.APPDATA, 'npm'))
  } else if (process.platform === 'darwin') paths.push('/opt/homebrew/bin', '/usr/local/bin')

  const dirs = new Set(paths.map(p => p.trim().replace(/^"|"$/g, '')).filter(isAbsolute).map(normalize))
  for (const dir of dirs) {
    // npm start prepends the project's .bin, which includes the SDK's own Codex.
    if (name === 'codex' && /[\\/]node_modules[\\/](?:\.bin[\\/]?$|@openai[\\/]codex[-\\/])/i.test(dir)) continue
    const native = join(dir, windows ? name + '.exe' : name)
    if (file(native)) return { file: native, prefix: [] }
    if (!windows || !file(join(dir, name + '.cmd'))) continue
    // Verify npm's target without executing a shell wrapper.
    const modules = basename(dir) === '.bin' ? dirname(dir) : join(dir, 'node_modules')
    if (name === 'codex') {
      const js = join(modules, '@openai', 'codex', 'bin', 'codex.js')
      if (file(js)) return { file: js, prefix: [] }
      continue
    }
    const pkg = join(modules, '@anthropic-ai', 'claude-code')
    const exe = join(pkg, 'bin', 'claude.exe')
    if (file(exe)) return { file: exe, prefix: [] }
    const legacy = join(pkg, 'cli.js')
    if (file(legacy)) {
      for (const bin of dirs) {
        const node = join(bin, 'node.exe')
        if (file(node)) return { file: node, prefix: [legacy] }
      }
    }
  }
}

export async function installed(provider: Program, env = process.env) {
  return !!await findProgram(provider, env)
}
