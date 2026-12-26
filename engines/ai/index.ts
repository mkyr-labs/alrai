import { mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Codex } from '@openai/codex-sdk'

export type Task = 'chat' | 'memory'

export interface Provider {
  complete(task: Task, prompt: string, schema?: object): Promise<string>
}

export function codexProvider(models = {
  chat: process.env.ALRAI_CHAT_MODEL || 'gpt-6.1-terra',
  memory: process.env.ALRAI_MEMORY_MODEL || 'gpt-6-luna'
}): Provider {
  // Use the installed login in place. Do not pass through arbitrary project secrets.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined &&
    /^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|codex_home|lang)$/i.test(key))) as Record<string, string>
  const client = new Codex({
    env,
    configOverrides: ['mcp_servers={}', 'features.shell_tool=false', 'features.apps=false',
      'features.multi_agent=false', 'history.persistence="none"', 'project_doc_max_bytes=0']
  })
  return {
    async complete(task, prompt, schema) {
      const dir = mkdtempSync(join(tmpdir(), 'alrai-'))
      try {
        const thread = client.startThread({
          model: models[task], sandboxMode: 'read-only', approvalPolicy: 'never', skipGitRepoCheck: true,
          workingDirectory: dir, webSearchMode: 'disabled', networkAccessEnabled: false
        })
        const result = await thread.run(prompt, { outputSchema: schema, signal: AbortSignal.timeout(90_000) })
        if (!result.finalResponse.trim()) throw new Error('Empty response.')
        return result.finalResponse.trim()
      } catch (error) {
        const detail = error instanceof Error && error.name === 'AbortError' ? ' timed out.' : ' failed.'
        throw new Error(`Codex ${task} (${models[task]})${detail} Check your login, connection and model access.`, { cause: error })
      } finally {
        rmdirSync(dir)
      }
    }
  }
}
