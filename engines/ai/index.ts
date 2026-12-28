import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { Codex } from '@openai/codex-sdk'
import childProcess from 'node:child_process'
import { dataHome } from '../../kit/files.ts'
import { chatGPT } from './chatgpt.ts'
import { credentialFile } from './credentials.ts'
import { apiProvider, localModel, localProvider } from './http.ts'
import { apiProviders, isApi, type ModelNames } from './catalog.ts'
import { installedProvider } from './pi.ts'
import { findProgram } from './install.ts'

export { chatGPT, credentialFile, apiProvider, localProvider }
export { exchange, type Interaction, type SignIn } from './signin.ts'
export { checkKey, KeyRejected } from './http.ts'
export { installed } from './install.ts'

export type Task = 'chat' | 'memory'

export interface Provider {
  complete(task: Task, prompt: string, schema?: object, signal?: AbortSignal, onText?: (text: string) => void): Promise<string>
}

// Pass only the active login location and normal OS paths. No project API keys.
function environment(config: string) {
  return Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined &&
    (key.toUpperCase() === config ||
     /^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang)$/i.test(key)))) as Record<string, string>
}

const overrides = () => ({ chat: process.env.ALRAI_CHAT_MODEL, memory: process.env.ALRAI_MEMORY_MODEL })
const configured = (defaults: ModelNames) => ({
  chat: process.env.ALRAI_CHAT_MODEL || defaults.chat,
  memory: process.env.ALRAI_MEMORY_MODEL || defaults.memory
})
const codexModels = { chat: 'gpt-6.1-terra', memory: 'gpt-6-luna' }

// Show the CLI selection without starting a provider or refreshing a sign-in.
export async function modelStatus() {
  const id = process.env.ALRAI_PROVIDER || 'claude'
  if (id === 'chatgpt') {
    const options = await chatGPT(dataHome()).options(overrides())
    return { id, names: options?.names }
  }
  const defaults = isApi(id) ? apiProviders[id] : id === 'claude' ? apiProviders.anthropic : id === 'codex' ? codexModels :
    id === 'local' ? { chat: localModel(), memory: localModel() } : undefined
  return { id, names: defaults && configured(defaults) }
}

export function selectedProvider(): Provider {
  const id = process.env.ALRAI_PROVIDER || 'claude'
  if (id === 'chatgpt') {
    return chatGPT(dataHome()).provider(overrides())
  }
  if (isApi(id)) {
    const defaults = apiProviders[id]
    const names = configured(defaults)
    const key = process.env[defaults.env]?.trim() ?? ''
    if (id === 'openrouter' && !key) {
      const file = credentialFile(dataHome(), 'openrouter')
      return {
        async complete(...args) {
          const saved = await file.read()
          if (!saved) throw new Error('Run alrai login openrouter or set OPENROUTER_API_KEY.')
          return apiProvider('openrouter', names, saved.access).complete(...args)
        },
      }
    }
    return apiProvider(id, names, key)
  }
  switch (id) {
    case 'claude': return claudeProvider()
    case 'codex': return codexProvider()
    case 'local': return localProvider()
    default: throw new Error('Choose claude, codex, local, chatgpt, openai, anthropic or openrouter for ALRAI_PROVIDER.')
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

export function claudeProvider(models = configured(apiProviders.anthropic)): Provider {
  return installedProvider('claude', models, async (task, prompt, schema, signal) => {
    const program = await findProgram('claude')
    signal?.throwIfAborted()
    if (!program) throw new Error('Claude Code not found. Just installed it? Restart Alrai.')
    const { file, prefix } = program
    const args = [...prefix, '--print', '--model', models[task], '--output-format', 'json',
      '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']
    if (schema) args.push('--json-schema', JSON.stringify(schema))
    const dir = mkdtempSync(join(tmpdir(), 'alrai-'))
    try {
      return await new Promise<string>((resolve, reject) => {
        const child = childProcess.execFile(file, args, {
          cwd: dir, env: environment('CLAUDE_CONFIG_DIR'), windowsHide: true, shell: false,
          timeout: 90_000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', signal
        }, (error, stdout, stderr) => {
          if (error?.code === 'ENOENT') return reject(new Error('Claude Code not found. Just installed it? Restart Alrai.'))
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
  })
}

export function codexProvider(models = configured(codexModels)): Provider {
  const client = new Codex({
    env: environment('CODEX_HOME'),
    configOverrides: ['mcp_servers={}', 'features.shell_tool=false', 'features.apps=false',
      'features.multi_agent=false', 'history.persistence="none"', 'project_doc_max_bytes=0']
  })
  return installedProvider('codex', models, async (task, prompt, schema, signal) => {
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
  })
}
