import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chatGPT, credentialFile } from './index.ts'

async function fixture(t: TestContext, expired = false) {
  const home = mkdtempSync(join(tmpdir(), 'alrai-signin-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = credentialFile(home, 'chatgpt')
  const refresh = randomUUID()
  await file.write({
    type: 'oauth', access: randomUUID(), refresh, expires: expired ? 0 : Date.now() + 60_000,
    // pi refuses refresh locally when the saved grant has lost its issued client ID.
    clientId: expired ? '' : 'issued', choices: [{ id: 'one', label: 'Model' }],
  })
  return { file, refresh, plan: chatGPT(home) }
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
