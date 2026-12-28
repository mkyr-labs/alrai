import { setTimeout as delay } from 'node:timers/promises'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { credentialFile, type Protection } from './credentials.ts'
import { exchange, Expired, ineligible, reconnect, type Interaction } from './signin.ts'
import { collect, registry } from './pi.ts'
import type { Provider } from './index.ts'
import { planLimit, type ModelNames } from './catalog.ts'

const base = 'https://api.openai.com/v1'
const failed = 'ChatGPT couldn’t finish the request. Please try again.'
type Choice = { id: string, label: string }
type Session = OAuthCredential & { choices: Choice[] }

function failure(status: number, code?: string) {
  if (status === 429 || code === 'subscription_sharing_usage_limit_exceeded') return planLimit
  if (status === 401 || code === 'subscription_sharing_invalid_user') return reconnect
  if (status === 403 || code === 'subscription_sharing_user_not_eligible') return ineligible
  if (status === 503 || code === 'subscription_sharing_usage_unavailable') return 'ChatGPT can’t check plan access right now. Try again later.'
  if (status === 400 || code === 'subscription_sharing_unsupported_capability') return 'ChatGPT couldn’t use this model. Choose another model in Settings.'
  return failed
}

async function catalog(credential: OAuthCredential): Promise<Choice[]> {
  const response = await fetch(base + '/models', { headers: { authorization: 'Bearer ' + credential.access },
    redirect: 'error', signal: AbortSignal.timeout(15000) }).catch(() => undefined)
  if (!response) throw new Error('Couldn’t load your ChatGPT models. Check your connection and try again.')
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(failure(response.status, body?.error?.code))
  if (!Array.isArray(body?.models)) throw new Error(failed)
  const choices: Choice[] = []
  for (const model of body.models) {
    if (model?.visibility !== 'list' || typeof model.slug !== 'string' || !model.slug ||
        typeof model.display_name !== 'string' || !model.display_name) continue
    const text = model.slug + model.display_name
    if (!/[\x00-\x1f\x7f]/.test(text) && !text.includes(credential.access) && !text.includes(credential.refresh)) {
      choices.push({ id: model.slug, label: model.display_name })
    }
  }
  if (!choices.length) throw new Error(ineligible)
  return choices
}

function select(choices: Choice[], preferred: Partial<ModelNames>) {
  const chat = preferred.chat || choices[0]!.id
  const memory = preferred.memory || choices.find(m => /mini|nano|luna/.test(m.id))?.id || chat
  if (![chat, memory].every(id => choices.some(choice => choice.id === id)))
    throw new Error('Choose a model available on your ChatGPT plan.')
  return { chat, memory }
}

function picker(choices: Choice[], preferred: Partial<ModelNames>) {
  const valid = (id?: string) => choices.find(choice => choice.id === id)?.id
  return { choices, names: select(choices, { chat: valid(preferred.chat), memory: valid(preferred.memory) }) }
}

async function revoke(credential: OAuthCredential) {
  const body = new URLSearchParams({ client_id: String(credential.clientId), token: credential.refresh, token_type_hint: 'refresh_token' })
  for (const attempt of [0, 1]) {
    if (attempt) await delay(500)
    const result = await fetch('https://auth.openai.com/api/accounts/oauth/revoke', {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000),
    }).catch(() => undefined)
    if (result?.status === 200) return true
    if (result && result.status < 500) break
  }
  return false
}

export function chatGPT(home: string, encryption?: Protection) {
  const store = credentialFile(home, 'chatgpt', encryption)

  async function current() {
    const saved: Session | undefined = await store.read()
    if (!saved) throw new Error('Sign in with ChatGPT first.')
    if (saved.expires > Date.now()) return saved
    try {
      const updated = { ...saved, ...await exchange(home, 'chatgpt', saved) }
      await store.write(updated)
      return updated
    } catch (error) {
      if (error instanceof Expired) store.remove()
      throw error
    }
  }

  return {
    async signedIn() { return !!await store.read() },
    login(input: Interaction) {
      return store.locked(async () => {
        if (store.exists()) throw new Error('Sign out before connecting another ChatGPT account.')
        const credential = await exchange(home, 'chatgpt', input)
        try {
          const choices = await catalog(credential)
          input.signal.throwIfAborted()
          await store.write({ ...credential, choices })
          return { choices, names: select(choices, {}) }
        } catch (error) {
          await revoke(credential)
          throw error
        }
      })
    },
    logout() {
      return store.locked(async () => {
        try {
          const saved: Session | undefined = await store.read()
          return !saved || await revoke(saved)
        } catch { return false }
        finally { store.remove() }
      })
    },
    async options(preferred: Partial<ModelNames>, refresh = false) {
      if (!refresh) {
        const saved: Session | undefined = await store.read()
        if (saved) return picker(saved.choices, preferred)
        return
      }
      return store.locked(async () => {
        const saved = await current()
        const choices = await catalog(saved)
        if (JSON.stringify(choices) !== JSON.stringify(saved.choices)) await store.write({ ...saved, choices })
        return picker(choices, preferred)
      })
    },
    provider(preferred: Partial<ModelNames>): Provider {
      return {
        async complete(task, prompt, schema, signal, onText) {
          signal?.throwIfAborted()
          const session = await store.locked(current)
          const names = select(session.choices, preferred)
          const models = registry('openai', names, 'openai-responses', base, openAIResponsesApi())
          const stop = AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])])
          let completed = false
          let unauthorized = false
          let problem = ''
          const result = await collect(models.stream(models.getModel('openai', names[task])!, {
            messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
          }, {
            signal: stop, apiKey: 'transport', env: {}, maxRetries: 0, cacheRetention: 'none',
            onPayload(payload) {
              // The plan route rejects API-only parameters such as max_output_tokens.
              const { model, input } = payload as Record<string, unknown>
              const text = schema ? { format: { type: 'json_schema', name: 'memory', strict: true, schema } } : undefined
              const reasoning = task === 'chat' ? { effort: 'low' } : undefined
              return { model, input, stream: true, store: false, text, reasoning }
            },
            async fetch(url, init) {
              if (String(url) !== base + '/responses' || init?.method !== 'POST' || !store.exists()) throw new Error()
              const response = await fetch(base + '/responses', {
                method: 'POST', redirect: 'error', body: init.body, signal: stop,
                headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session.access },
              })
              if (response.ok) return response
              const body = await response.json().catch(() => null)
              if (response.status === 401) unauthorized = true
              else problem = failure(response.status, body?.error?.code)
              return new Response(null, { status: response.status })
            },
            onProviderStreamEvent(data) {
              const event = data as { type: string, code?: string, response?: { error?: { code?: string } } }
              if (event.type === 'response.completed') completed = true
              if (event.type === 'response.failed' || event.type === 'error')
                problem = failure(0, event.response?.error?.code ?? event.code)
            },
          }), task === 'chat' ? onText : undefined, [session.access, session.refresh]).catch(() => undefined)
          if (unauthorized) {
            // A different process may have refreshed or signed out during the request.
            await store.locked(async () => {
              const saved: Session | undefined = await store.read()
              if (saved?.refresh === session.refresh) await store.write({ ...saved, expires: 0 })
            })
            problem = 'Please send that again.'
          }
          signal?.throwIfAborted()
          if (problem) throw new Error(problem)
          const answer = result?.content.filter(part => part.type === 'text').map(part => part.text).join('').trim()
          if (!completed || result?.stopReason !== 'stop' || !answer ||
              answer.includes(session.access) || answer.includes(session.refresh)) throw new Error(failed)
          return answer
        },
      }
    },
  }
}
