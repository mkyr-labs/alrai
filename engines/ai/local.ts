import type { Provider } from './index.ts'

export function localProvider(
  server = process.env.ALRAI_LOCAL_URL || 'http://127.0.0.1:9931',
  model = process.env.ALRAI_LOCAL_MODEL || 'Qwen3.5-4B-Q4_K_M'
): Provider {
  const port = /^http:\/\/127\.0\.0\.1(?::(\d{1,5}))?(?:\/v1)?\/?$/.exec(server)
  if (!port || (port[1] && (Number(port[1]) < 1 || Number(port[1]) > 65535))) {
    throw new Error('Use a local llama-server address such as http://127.0.0.1:9931.')
  }
  const endpoint = new URL('/v1/chat/completions', server)
  const models = { chat: process.env.ALRAI_CHAT_MODEL || model, memory: process.env.ALRAI_MEMORY_MODEL || model }
  return {
    async complete(task, prompt, schema, signal) {
      const messages = [{ role: 'user', content: prompt }]
      if (task === 'chat') messages.unshift({
        role: 'system',
        content: 'You can only reply in this chat. For a new detail, acknowledge it briefly. Never promise to contact people, send messages, update files or perform actions.'
      })
      const body = {
        model: models[task], messages,
        stream: false, temperature: 0, max_tokens: 1024,
        chat_template_kwargs: { enable_thinking: false },
        response_format: schema && { type: 'json_schema', json_schema: { name: 'memory', strict: true, schema } }
      }
      const timeout = AbortSignal.timeout(90_000)
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      }).catch(error => {
        if (error.name === 'TimeoutError') throw new Error('Local model timed out after 90 seconds.')
        throw new Error(`Cannot reach llama-server at ${endpoint.origin}. Start it or check ALRAI_LOCAL_URL.`)
      })
      if (!response.ok) {
        if (response.status === 503) throw new Error('The local model is still loading. Try again shortly.')
        throw new Error(`Local ${task} failed (HTTP ${response.status}). Check the loaded model and context size.`)
      }
      const result = await response.json().catch(() => undefined)
      const choice = result?.choices?.[0]
      if (choice?.finish_reason === 'length') throw new Error('The local model ran out of space. Use a larger context or a shorter message.')
      const text = choice?.message?.content
      if (typeof text !== 'string' || !text.trim()) throw new Error('The local model returned an empty or invalid response.')
      return text.trim()
    }
  }
}
