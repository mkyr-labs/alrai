import {
  createAssistantMessageEventStream, createModels, createProvider,
  type Api, type AssistantMessage, type AssistantMessageEventStream, type Model, type ProviderStreams, type StreamOptions,
} from '@earendil-works/pi-ai'
import type { ModelNames } from './catalog.ts'
import type { Provider, Task } from './index.ts'

export function registry(id: string, names: ModelNames, api: Api, baseUrl: string, streams: ProviderStreams, maxTokens = 4096) {
  function model(name: string): Model<Api> {
    return {
      id: name, name, api, baseUrl, provider: id, input: ['text'], reasoning: false,
      contextWindow: 32768, maxTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }
  }
  const models = createModels()
  models.setProvider(createProvider({
    id, baseUrl, models: [...new Set([names.chat, names.memory])].map(model), api: streams,
    // Authentication is supplied by Alrai's transport or the member's installed program.
    auth: { apiKey: { name: id, resolve: async () => ({ auth: {} }) } },
  }))
  return models
}

// Only visible text deltas reach the UI. Hold back any possible start
// of a transport secret, even across chunks. The final result is still
// subject to each provider's completion and error checks.
export async function collect(stream: AssistantMessageEventStream, onText?: (text: string) => void, secrets: string[] = []) {
  if (onText) {
    let text = ''
    for await (const event of stream) {
      if (event.type !== 'text_delta') continue
      text += event.delta
      if (secrets.some(secret => {
        if (!secret) return false
        if (text.includes(secret.slice(0, 8))) return true
        for (let n = 1; n < 8; n++) if (text.endsWith(secret.slice(0, n))) return true
        return false
      })) continue
      onText(text)
    }
  }
  return stream.result()
}

// The installed clients return one final answer. Adapt that answer to pi's event protocol.
export function installedProvider(id: 'claude' | 'codex', names: ModelNames, run: Provider['complete']): Provider {
  type Options = StreamOptions & { task?: Task, schema?: object }
  const stream: ProviderStreams['stream'] = (model, context, options: Options = {}) => {
    const events = createAssistantMessageEventStream()
    const message: AssistantMessage = {
      role: 'assistant', api: model.api, provider: id, model: model.id, content: [], timestamp: Date.now(),
      stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    }
    const input = context.messages.at(-1)
    events.push({ type: 'start', partial: message })
    void (async () => {
      try {
        if (input?.role !== 'user' || typeof input.content !== 'string') throw new Error('Expected a text prompt.')
        const text = await run(options.task ?? 'chat', input.content, options.schema, options.signal)
        message.content.push({ type: 'text', text })
        events.push({ type: 'text_start', contentIndex: 0, partial: message })
        events.push({ type: 'text_delta', contentIndex: 0, delta: text, partial: message })
        events.push({ type: 'text_end', contentIndex: 0, content: text, partial: message })
        events.push({ type: 'done', reason: 'stop', message })
      } catch (error) {
        message.stopReason = options.signal?.aborted ? 'aborted' : 'error'
        message.errorMessage = error instanceof Error ? error.message : 'The installed provider failed.'
        events.push({ type: 'error', reason: message.stopReason, error: message })
      }
    })()
    return events
  }
  const models = registry(id, names, 'alrai-' + id, '', { stream, streamSimple: stream })
  return {
    async complete(task, prompt, schema, signal) {
      const options = { task, schema, signal }
      const result = await models.complete(models.getModel(id, names[task])!, {
        messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
      }, options)
      signal?.throwIfAborted()
      const answer = result.content[0]
      if (answer?.type !== 'text') throw new Error(result.errorMessage || 'The installed provider failed.')
      return answer.text
    },
  }
}
