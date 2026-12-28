import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { apiProviders, type ApiId, type ModelNames } from './catalog.ts'
import type { Provider } from './index.ts'
import { collect, registry } from './pi.ts'

const endpoints = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  openrouter: 'https://openrouter.ai/api/v1',
}

export class KeyRejected extends Error {
  constructor() { super('Key rejected. Check your API key and its permissions.') }
}

function checkApiStatus(status: number | undefined, onRejected?: () => void) {
  if (status === 401 || status === 403) {
    onRejected?.()
    throw new KeyRejected()
  }
  if (status === 402 || status === 429) {
    throw new Error("No credit left or too many requests. Check your credit on the provider's site.")
  }
}

function headers(id: ApiId, key: string): Headers {
  if (!key || /[^\x21-\x7e]/.test(key) || key.length > 4096 ||
      (id === 'anthropic' && key.includes('sk-ant-oat'))) throw new KeyRejected()
  const auth = new Headers()
  if (id === 'anthropic') {
    auth.set('anthropic-version', '2023-06-01')
    auth.set('x-api-key', key)
  } else auth.set('authorization', 'Bearer ' + key)
  return auth
}

// A credential-only check on explicit Save. No prompt or paid inference.
export async function checkKey(id: ApiId, key: string) {
  const path = id === 'anthropic' ? '/v1/models?limit=1' : id === 'openrouter' ? '/key' : '/models'
  const auth = headers(id, key)
  const response = await fetch(endpoints[id] + path, {
    headers: auth, redirect: 'error', signal: AbortSignal.timeout(10000),
  }).catch(() => undefined)
  await response?.body?.cancel().catch(() => {})
  checkApiStatus(response?.status)
  if (!response?.ok) throw new Error('Couldn’t check the key. Check your connection and credit, then try again.')
}

export function apiProvider(id: ApiId, names: ModelNames, key: string, onRejected?: () => void): Provider {
  if (!key) throw new Error('Set ' + apiProviders[id].env + ' to use ' + apiProviders[id].name + '.')
  return httpProvider(id, names, endpoints[id], headers(id, key), key, onRejected)
}

export const localModel = () => process.env.ALRAI_LOCAL_MODEL || 'Qwen3.5-4B-Q4_K_M'

export function localProvider(
  server = process.env.ALRAI_LOCAL_URL || 'http://127.0.0.1:9931',
  model = localModel()
): Provider {
  const port = /^http:\/\/127\.0\.0\.1(?::(\d{1,5}))?(?:\/v1)?\/?$/.exec(server)
  if (!port || (port[1] && (Number(port[1]) < 1 || Number(port[1]) > 65535))) {
    throw new Error('Use a local llama-server address such as http://127.0.0.1:9931.')
  }
  const names = { chat: process.env.ALRAI_CHAT_MODEL || model, memory: process.env.ALRAI_MEMORY_MODEL || model }
  return httpProvider('local', names, new URL('/v1', server).href, new Headers())
}

// Some local OpenAI-compatible servers return a single completion even with stream enabled.
async function localStream(response: Response) {
  if (response.headers.get('content-type')?.includes('text/event-stream')) return response
  const body = await response.json()
  const choice = body.choices?.[0]
  if (!choice?.message) throw new Error('Invalid local response.')
  const chunk = { ...body, choices: [{ ...choice, index: 0, delta: choice.message, finish_reason: choice.finish_reason ?? 'stop' }] }
  return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function httpProvider(id: ApiId | 'local', names: ModelNames, base: string, auth: Headers, key?: string, onRejected?: () => void): Provider {
  const local = id === 'local'
  const anthropic = id === 'anthropic'
  const maxTokens = local ? 1024 : 16_384
  const endpoint = base + (anthropic ? '/v1/messages' : '/chat/completions')
  const models = registry(id, names, anthropic ? 'anthropic-messages' : 'openai-completions',
    base, anthropic ? anthropicMessagesApi() : openAICompletionsApi(), maxTokens)
  return {
    async complete(task, prompt, schema, signal, onText) {
      const timeout = AbortSignal.timeout(90_000)
      const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
      let status = 0
      const result = await collect(models.stream(models.getModel(id, names[task])!, {
        systemPrompt: local && task === 'chat'
          ? 'For a new detail, acknowledge it briefly. You may request listed plugin commands as instructed. Only report an action as complete when its result confirms success. A queued change is still awaiting approval. Never promise actions outside the listed commands.'
          : undefined,
        messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
      }, {
        signal: stop, maxRetries: 0, maxTokens, cacheRetention: 'none',
        // Keep real keys out of pi, third-party SDK logs and ambient SDK credentials.
        apiKey: 'transport', env: {},
        onPayload(payload) {
          const body = payload as Record<string, unknown>
          if (local) {
            body.temperature = 0
            body.chat_template_kwargs = { enable_thinking: false }
            body.max_tokens = maxTokens
            delete body.max_completion_tokens
            delete body.stream_options
          }
          if (schema) {
            if (anthropic) body.output_config = { format: { type: 'json_schema', schema } }
            else body.response_format = { type: 'json_schema', json_schema: { name: 'memory', strict: true, schema } }
          }
        },
        async fetch(input, init) {
          // pi supplies the request body. Only this fixed endpoint gets this provider's key.
          const url = new URL(input instanceof Request ? input.url : String(input))
          if (url.origin + url.pathname !== endpoint || init?.method !== 'POST' || typeof init.body !== 'string')
            throw new Error('Unexpected provider request.')
          const headers = new Headers(auth)
          headers.set('content-type', 'application/json')
          const response = await fetch(endpoint, { method: 'POST', headers, body: init.body, redirect: 'error', signal: stop })
          status = response.status
          if (!response.ok) {
            await response.body?.cancel().catch(() => {})
            return new Response(null, { status })
          }
          return local ? localStream(response) : response
        },
      }), task === 'chat' ? onText : undefined, key ? [key] : []).catch(() => undefined)
      signal?.throwIfAborted()
      if (!local) checkApiStatus(status, onRejected)
      const name = local ? 'Local model' : apiProviders[id].name
      if (timeout.aborted) throw new Error(name + ' timed out after 90 seconds.')
      if (local && status === 503) throw new Error('The local model is still loading. Try again shortly.')
      if (local && !status) throw new Error('Cannot reach llama-server at ' + new URL(base).origin + '. Start it or check ALRAI_LOCAL_URL.')
      if (result?.stopReason === 'length') {
        throw new Error(local
          ? 'Local model ran out of space. Use a larger context or a shorter message.'
          : 'The answer got too long. Ask for a shorter answer or split it up.')
      }
      const answer = result?.content.filter(part => part.type === 'text').map(part => part.text).join('').trim()
      if (!answer || result?.stopReason !== 'stop' || (key && answer.includes(key))) {
        const code = status >= 400 ? ' (HTTP ' + status + ')' : ''
        const advice = local ? 'Check the connection, model name and access.'
          : 'Check your connection, model name, access and credit.'
        throw new Error(name + ' ' + task + ' failed' + code + '. ' + advice)
      }
      return answer
    },
  }
}
