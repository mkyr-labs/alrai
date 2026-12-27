import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathIn } from '../../kit/files.ts'
import type { SignIn } from './signin.ts'

export type Protection = { seal(value: string): Promise<string>, open(value: string): Promise<string> }

// Windows Node has no safeStorage. Pass bytes to the built-in DPAPI binding on stdin only.
function protect(value: string, operation: 'Protect' | 'Unprotect') {
  if (process.platform !== 'win32') return value
  const shell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const program = `$ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $data=[Convert]::FromBase64String([Console]::In.ReadToEnd())
    $result=[Security.Cryptography.ProtectedData]::${operation}($data,$null,'CurrentUser')
    [Console]::Out.Write([Convert]::ToBase64String($result))`
  const output = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', program], {
    input: operation === 'Protect' ? Buffer.from(value).toString('base64') : value,
    encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: 'pipe',
  })
  return operation === 'Protect' ? output : Buffer.from(output, 'base64').toString()
}

export function credentialFile(home: string, id: SignIn, encryption?: Protection) {
  const scope = encryption ? 'desktop' : 'cli'
  const name = '.auth/' + scope + '-' + id
  const file = () => pathIn(home, name)
  const folder = () => mkdirSync(pathIn(home, '.auth'), { recursive: true, mode: 0o700 })
  return {
    home,
    exists: () => existsSync(file()),
    remove() { if (existsSync(file())) unlinkSync(file()) },
    async read() {
      if (!existsSync(file())) return
      try {
        if (process.platform !== 'win32') {
          const info = statSync(file())
          if ((info.mode & 0o077) || info.uid !== process.getuid!()) throw new Error()
        }
        const text = readFileSync(file(), 'utf8')
        const entry = JSON.parse(encryption ? await encryption.open(text) : protect(text, 'Unprotect'))
        if (entry.name !== name || typeof entry.value?.access !== 'string' || !entry.value.access) throw new Error()
        if (id === 'chatgpt' && (entry.value.type !== 'oauth' || typeof entry.value.refresh !== 'string' ||
            !entry.value.refresh || !Array.isArray(entry.value.choices))) throw new Error()
        return entry.value
      } catch { throw new Error('Couldn’t unlock the saved sign-in. Sign out and sign in again.') }
    },
    async write(value: object) {
      folder()
      const temporary = name + '.' + randomUUID()
      try {
        const text = JSON.stringify({ name, value })
        const contents = encryption ? await encryption.seal(text) : protect(text, 'Protect')
        writeFileSync(pathIn(home, temporary), contents, { flag: 'wx', flush: true, mode: 0o600 })
        renameSync(pathIn(home, temporary), file())
      } catch { throw new Error('Couldn’t save the sign-in securely on this computer.') }
      finally { if (existsSync(pathIn(home, temporary))) unlinkSync(pathIn(home, temporary)) }
    },
    // A transaction on an empty file gives us a cross-process lock released even on a crash.
    // No credentials enter SQLite. Only one process may rotate a refresh token at a time.
    async locked<T>(run: () => Promise<T>) {
      folder()
      const lock = new DatabaseSync(pathIn(home, name + '.lock'))
      try {
        try { lock.exec('BEGIN IMMEDIATE') }
        catch { throw new Error('Another sign-in or refresh is in progress. Try again shortly.') }
        return await run()
      } finally { lock.close() }
    },
  }
}
