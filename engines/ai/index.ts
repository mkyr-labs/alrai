import { accessSync, constants, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { Codex } from '@openai/codex-sdk'
import { execFile } from 'node:child_process'
import { localProvider } from './local.ts'

export { localProvider }

export type Task = 'chat' | 'memory'

export interface Provider {
  complete(task: Task, prompt: string, schema?: object, signal?: AbortSignal): Promise<string>
}

// Pass only the active login location and normal OS paths. No project API keys.
function environment(config: string) {
  return Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined &&
    (key.toUpperCase() === config ||
     /^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang)$/i.test(key)))) as Record<string, string>
}

export function selectedProvider(): Provider {
  switch (process.env.ALRAI_PROVIDER || 'claude') {
    case 'claude': return claudeProvider()
    case 'codex': return codexProvider()
    case 'local': return localProvider()
    default: throw new Error('Choose claude, codex or local for ALRAI_PROVIDER.')
  }
}

function cleanup(dir: string) {
  const path = resolve(dir)
  if (dirname(path) !== resolve(tmpdir()) || !basename(path).startsWith('alrai-')) return
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    console.warn('Could not remove a temporary Alrai provider folder.')
  }
}

function findClaude() {
  // npm's .cmd is a shell wrapper. Resolve the installed target so arguments never pass through cmd.exe.
  if (process.platform === 'win32') {
    for (const entry of (process.env.PATH ?? '').split(delimiter)) {
      const bin = entry.replace(/^"|"$/g, '')
      if (!isAbsolute(bin)) continue
      const native = join(bin, 'claude.exe')
      if (existsSync(native)) return { file: native, prefix: [] }
      if (!existsSync(join(bin, 'claude.cmd'))) continue
      const modules = basename(bin) === '.bin' ? dirname(bin) : join(bin, 'node_modules')
      const pkg = join(modules, '@anthropic-ai', 'claude-code')
      const exe = join(pkg, 'bin', 'claude.exe')
      if (existsSync(exe)) return { file: exe, prefix: [] }
      const legacy = join(pkg, 'cli.js')
      if (existsSync(legacy)) return { file: 'node', prefix: [legacy] }
    }
  } else {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      if (!isAbsolute(dir)) continue
      const file = join(dir, 'claude')
      try {
        accessSync(file, constants.X_OK)
        if (statSync(file).isFile()) return { file, prefix: [] }
      } catch { /* Continue looking along PATH. */ }
    }
  }
}

export function installed(provider: 'claude' | 'codex') {
  if (provider === 'claude') return !!findClaude()
  // The SDK resolves and checks its platform binary in the constructor.
  // Only thread.run launches it. Never inspect the member's credentials.
  try { new Codex(); return true } catch { return false }
}

export function claudeProvider(models = {
  chat: process.env.ALRAI_CHAT_MODEL || 'claude-sonnet-5-6',
  memory: process.env.ALRAI_MEMORY_MODEL || 'claude-haiku-5-5'
}): Provider {
  return {
    async complete(task, prompt, schema, signal) {
      const { file, prefix } = findClaude() ?? { file: 'claude', prefix: [] }
      const args = [...prefix, '--print', '--model', models[task], '--output-format', 'json',
        '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']
      if (schema) args.push('--json-schema', JSON.stringify(schema))
      const dir = mkdtempSync(join(tmpdir(), 'alrai-'))
      try {
        return await new Promise<string>((resolve, reject) => {
          const child = execFile(file, args, {
            cwd: dir, env: environment('CLAUDE_CONFIG_DIR'), windowsHide: true, shell: false,
            timeout: 90_000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', signal
          }, (error, stdout, stderr) => {
            if (error?.code === 'ENOENT') return reject(new Error('Install Claude Code and put claude on PATH.'))
            if (error?.killed) return reject(new Error('Claude Code timed out after 90 seconds.'))
            if (error && /not logged in|please (?:run .*login|sign in|log in)|authentication (?:failed|required)|unauthorized|invalid api key/i.test(stdout + stderr)) {
              return reject(new Error('Claude Code is not signed in. Sign in to Claude Code and try again.'))
            }
            try {
              const response = JSON.parse(stdout)
              const value = schema ? JSON.stringify(response.structured_output) : response.result
              if (!error && !response.is_error && typeof value === 'string' && value.trim()) return resolve(value.trim())
            } catch { /* Do not echo raw provider output or private context into logs. */ }
            reject(new Error(`Claude Code ${task} (${models[task]}) failed. Check sign-in, model access and CLI version.`))
          })
          // A failed launch can close stdin before the write. The callback reports the failure.
          child.stdin?.on('error', () => {}).end(prompt)
        })
      } finally {
        cleanup(dir)
      }
    }
  }
}

export function codexProvider(models = {
  chat: process.env.ALRAI_CHAT_MODEL || 'gpt-6.1-terra',
  memory: process.env.ALRAI_MEMORY_MODEL || 'gpt-6-luna'
}): Provider {
  const client = new Codex({
    env: environment('CODEX_HOME'),
    configOverrides: ['mcp_servers={}', 'features.shell_tool=false', 'features.apps=false',
      'features.multi_agent=false', 'history.persistence="none"', 'project_doc_max_bytes=0']
  })
  return {
    async complete(task, prompt, schema, signal) {
      const dir = mkdtempSync(join(tmpdir(), 'alrai-'))
      try {
        const thread = client.startThread({
          model: models[task], sandboxMode: 'read-only', approvalPolicy: 'never', skipGitRepoCheck: true,
          workingDirectory: dir, webSearchMode: 'disabled', networkAccessEnabled: false
        })
        const timeout = AbortSignal.timeout(90_000)
        const result = await thread.run(prompt, { outputSchema: schema, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
        if (!result.finalResponse.trim()) throw new Error('Empty response.')
        return result.finalResponse.trim()
      } catch (error) {
        const detail = error instanceof Error && error.name === 'AbortError' ? ' timed out.' : ' failed.'
        throw new Error(`Codex ${task} (${models[task]})${detail} Check your login, connection and model access.`, { cause: error })
      } finally {
        cleanup(dir)
      }
    }
  }
}
