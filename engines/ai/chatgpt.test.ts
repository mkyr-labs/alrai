import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import threads, { type WorkerOptions } from 'node:worker_threads'
import type { Protection } from './credentials.ts'
import { chatGPT, credentialFile } from './index.ts'

async function fixture(t: TestContext, expired = false, protection?: Protection) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-signin-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = credentialFile(home, 'chatgpt', protection)
  const refresh = randomUUID()
  await file.write({
    type: 'oauth', access: randomUUID(), refresh, expires: expired ? 0 : Date.now() + 60_000,
    // pi refuses refresh locally when the saved grant has lost its issued client ID.
    clientId: expired ? '' : 'issued', choices: [{ id: 'one', label: 'Model' }],
  })
  return { file, refresh, plan: chatGPT(home, protection) }
}

test('ChatGPT sign-out revokes and deletes the session and prevents further calls from an existing provider', async t => {
  const { file, refresh, plan } = await fixture(t)
  const ai = plan.provider({})
  const transport = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://auth.openai.com/api/accounts/oauth/revoke')
    assert((init.body as URLSearchParams).get('token') === refresh)
    assert.equal(init.redirect, 'error')
    return new Response(null)
  })
  assert(await plan.logout())
  assert(!file.exists())
  await assert.rejects(ai.complete('chat', 'Hello'), /Sign in/)
  await assert.rejects(ai.complete('memory', 'Summarize'), /Sign in/)
  assert.equal(transport.mock.callCount(), 1)
})

test('a failed ChatGPT refresh asks for sign-in again without leaking token details', async t => {
  const { refresh, plan } = await fixture(t, true)
  await assert.rejects(plan.provider({}).complete('chat', 'Hello'), (error: Error) =>
    /sign in again/i.test(error.message) && !error.message.includes(refresh))
})

for (const outcome of ['invalid_grant', 'success']) {
  test('ChatGPT 401 waits for the next message before refresh: ' + outcome, async t => {
    // Keep the fake grant in memory instead of starting PowerShell on each read and write.
    let saved = ''
    const { file, plan } = await fixture(t, false, {
      async seal(value) { saved = value; return 'sealed' },
      async open() { return saved },
    })
    const ai = plan.provider({})
    const access = randomUUID()
    const grant = outcome === 'invalid_grant' ? { error: outcome } :
      { access_token: access, refresh_token: randomUUID(), expires_in: 3600, scope: 'chatgpt.tokens.use.direct' }

    // The OAuth worker has its own fetch. Stub only the transport, keeping pi's refresh logic.
    const preload = `globalThis.fetch = async () => Response.json(${JSON.stringify(grant)}, {status: ${'error' in grant ? 400 : 200}})`
    const Worker = threads.Worker
    threads.Worker = class extends Worker {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, { ...options, execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(preload)] })
      }
    }
    syncBuiltinESMExports()
    t.after(() => { threads.Worker = Worker; syncBuiltinESMExports() })

    let calls = 0
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      if (++calls === 1) return new Response(null, { status: 401 })
      assert(new Headers(init.headers).get('authorization') === 'Bearer ' + access)
      const item = { type: 'message', id: 'm', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] }
      const events = [{ type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { status: 'completed', output: [item] } }]
      return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } })
    })
    await assert.rejects(ai.complete('chat', 'Hello'), /Please send that again\./)
    assert.equal(calls, 1)
    assert.equal((await file.read()).expires, 0)
    if (outcome === 'invalid_grant') {
      await assert.rejects(ai.complete('chat', 'Hello again'), /sign in again/i)
      assert(!await plan.signedIn())
      assert.equal(calls, 1)
    } else {
      assert.equal(await ai.complete('chat', 'Hello again'), 'Hi')
      assert((await file.read()).refresh === grant.refresh_token)
      assert.equal(calls, 2)
    }
  })
}
