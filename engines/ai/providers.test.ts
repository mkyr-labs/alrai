import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { Codex } from '@openai/codex-sdk'
import { selectedProvider } from './index.ts'

const schema = { type: 'object', properties: {}, additionalProperties: false }
async function exercise() {
  const ai = selectedProvider()
  assert.equal(await ai.complete('chat', 'Hello'), 'Hi')
  assert.equal(await ai.complete('memory', 'Summarize', schema), '{}')
}

test('switching providers sends each model, credential and extraction schema only to its destination', async t => {
  const original = process.env
  t.after(() => { process.env = original })
  process.env = { ...original, ALRAI_CHAT_MODEL: 'fast', ALRAI_MEMORY_MODEL: 'small',
    ALRAI_LOCAL_URL: 'http://127.0.0.1:9931', OPENAI_API_KEY: randomUUID(),
    OPENROUTER_API_KEY: randomUUID(), ANTHROPIC_API_KEY: randomUUID() }
  const endpoints = {
    local: 'http://127.0.0.1:9931/v1/chat/completions',
    openai: 'https://api.openai.com/v1/chat/completions',
    anthropic: 'https://api.anthropic.com/v1/messages',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const id = process.env.ALRAI_PROVIDER as keyof typeof endpoints
    const anthropic = id === 'anthropic'
    const auth = new Headers(init.headers)
    const key = process.env[id.toUpperCase() + '_API_KEY']
    assert.equal(url, endpoints[id])
    assert.equal(init.redirect, 'error')
    assert(auth.get('x-api-key') === (anthropic ? key : null))
    assert(auth.get('authorization') === (anthropic || id === 'local' ? null : 'Bearer ' + key))
    const body = JSON.parse(String(init.body))
    const memory = ++calls % 2 === 0
    assert.equal(body.model, memory ? 'small' : 'fast')
    assert.deepEqual(body.output_config?.format.schema ?? body.response_format?.json_schema.schema,
      memory ? schema : undefined)
    const text = memory ? '{}' : 'Hi'
    const events = [
      { type: 'message_start', message: { id: 'm', usage: { input_tokens: 4, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ]
    const stream = anthropic ? events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('')
      : 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  })
  for (const id of Object.keys(endpoints)) {
    process.env.ALRAI_PROVIDER = id
    await exercise()
  }
  assert.equal(calls, 8)
  process.env.ALRAI_PROVIDER = 'codex'
  t.mock.method(Codex.prototype, 'startThread', ({ model }: { model: string }) => ({
    async run(prompt: string, options: { outputSchema?: object }) {
      const memory = prompt === 'Summarize'
      assert.equal(model, memory ? 'small' : 'fast')
      assert.deepEqual(options.outputSchema, memory ? schema : undefined)
      return { finalResponse: memory ? '{}' : 'Hi' }
    },
  }))
  await exercise()
})

test('Claude Code uses fixed arguments, no shell or API keys, and stdin for the entire prompt', async t => {
  const original = process.env
  const dir = mkdtempSync(join(tmpdir(), 'alrai-program-'))
  t.after(() => { process.env = original; rmSync(dir, { recursive: true, force: true }) })
  const file = join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude')
  writeFileSync(file, '', { mode: 0o755 })
  process.env = { ALRAI_PROVIDER: 'claude', ALRAI_MEMORY_MODEL: 'small', PATH: dir, TMP: dir, TMPDIR: dir, ANTHROPIC_API_KEY: randomUUID() }
  const prompt = 'a "quoted" line\n--tools something & more'
  const launch = t.mock.method(childProcess, 'execFile', (path: string, args: string[], options: childProcess.ExecFileOptions,
    callback: (error: null, out: string) => void) => {
    assert.equal(path, file)
    assert.equal(options.shell, false)
    assert(!options.env?.ANTHROPIC_API_KEY)
    assert.deepEqual(args, ['--print', '--model', 'small', '--output-format', 'json',
      '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--json-schema', JSON.stringify(schema)])
    const stdin = new PassThrough()
    stdin.once('finish', () => {
      assert.equal(stdin.read().toString(), prompt)
      callback(null, '{"structured_output":{}}')
    })
    return { stdin }
  })
  assert.equal(await selectedProvider().complete('memory', prompt, schema), '{}')
  assert.equal(launch.mock.callCount(), 1)
})
