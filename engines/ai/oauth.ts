// pi's OAuth adapters use global fetch and discard the ID token. Run them in a
// short-lived worker so validation and redirect restrictions only affect this exchange.
import { createPublicKey, verify } from 'node:crypto'
import { parentPort, workerData } from 'node:worker_threads'
import type { OAuthCredential } from '@earendil-works/pi-ai'

const { id, device, refresh } = workerData
const port = parentPort!
const router = id === 'openrouter'
const issuer = 'https://auth.openai.com'
const endpoint = router ? 'https://openrouter.ai/api/v1/auth/keys' : issuer + '/api/accounts/oauth/token'
const request = globalThis.fetch
const signal = AbortSignal.timeout(refresh ? 30_000 : 300_000)
let nonce = ''
let subject = ''
let redirect = ''
let failure = 'failed'

async function verifyIdentity(token: string, clientId: string) {
  const parts = token.split('.')
  if (parts.length !== 3 || !nonce || !clientId) throw new Error()
  const [header, payload, signature] = parts as [string, string, string]
  const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url').toString())
  if (alg !== 'RS256' || typeof kid !== 'string') throw new Error()
  const response = await request(issuer + '/.well-known/jwks.json', { redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error()
  const { keys } = await response.json()
  const key = keys.find((k: { kid: string, kty: string }) => k.kid === kid && k.kty === 'RSA')
  if (!key || !verify('RSA-SHA256', Buffer.from(header + '.' + payload),
    createPublicKey({ format: 'jwk', key }), Buffer.from(signature, 'base64url'))) throw new Error()
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== issuer || !audience.includes(clientId) || claims.nonce !== nonce ||
      ((claims.azp !== undefined || audience.length > 1) && claims.azp !== clientId) || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() ||
      typeof claims.sub !== 'string' || !claims.sub) throw new Error()
  subject = claims.sub
}

globalThis.fetch = async (url, init) => {
  if (url !== endpoint || init?.method !== 'POST') throw new Error()
  const response = await request(endpoint, { ...init, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]) })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const code = data?.error?.code ?? data?.error
    if (refresh && ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
      'refresh_token_invalidated', 'refresh_token_reused'].includes(code)) failure = 'expired'
    else if (!router && response.status === 403) failure = 'ineligible'
    // pi may include response bodies in exceptions or the callback page.
    return new Response(null, { status: response.status })
  }
  if (!router && !refresh) {
    const params = init.body as URLSearchParams
    await verifyIdentity(data.id_token, params.get('client_id') ?? '')
  }
  return Response.json(data)
}

async function run() {
  const provider = router
    ? (await import('@earendil-works/pi-ai/providers/openrouter')).openrouterProvider()
    : (await import('@earendil-works/pi-ai/providers/openai')).openaiProvider()
  const flow = provider.auth.oauth!
  if (refresh) return flow.refresh(refresh as OAuthCredential, signal)
  const credential = await flow.login({
    signal,
    notify(event) {
      if (event.type !== 'auth_url') return
      const url = new URL(event.url)
      if (url.origin + url.pathname !== (router ? 'https://openrouter.ai/auth' : issuer + '/api/accounts/authorize') ||
          url.username || url.password || url.searchParams.has('id_token_hint')) throw new Error()
      nonce = url.searchParams.get('nonce') ?? ''
      redirect = url.searchParams.get(router ? 'callback_url' : 'redirect_uri') ?? ''
      port.postMessage({ url: url.href })
    },
    prompt(input) {
      return new Promise((resolve, reject) => {
        input.signal?.addEventListener('abort', () => reject(new Error()), { once: true })
        port.once('message', value => {
          try {
            const url = new URL(value)
            if (url.origin + url.pathname !== redirect || !url.searchParams.has('code')) throw new Error()
            resolve(value)
          } catch { failure = 'redirect'; reject(new Error()) }
        })
      })
    },
  }, { agentName: 'Alrai', getDeviceId: () => device })
  if (!router && !subject) throw new Error()
  return { ...credential, subject }
}

run().then(credential => port.postMessage({ credential }), error => {
  if (error instanceof Error && error.message.startsWith('Port 1455 is in use')) failure = 'port'
  if (error instanceof Error && (error.message.startsWith('OpenAI OAuth grant did not include') ||
      error.message === 'ChatGPT authorization failed: access_denied')) failure = 'permission'
  port.postMessage({ failure })
})
