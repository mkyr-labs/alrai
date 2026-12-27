import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { pathIn } from '../../kit/files.ts'
import type { signIns } from './catalog.ts'

export type SignIn = typeof signIns[number]
export type Interaction = { signal: AbortSignal, open(url: string): void, paste(signal: AbortSignal): Promise<string> }

export const ineligible = 'This account, workspace or plan isn’t eligible to use ChatGPT in Alrai. Choose another account or AI.'
export const reconnect = 'Your ChatGPT session expired. Sign in again.'
export class Expired extends Error {
  constructor() { super(reconnect) }
}

// Both clients in this installation share an opaque host ID, never credentials.
function deviceId(home: string) {
  mkdirSync(pathIn(home, '.auth'), { recursive: true, mode: 0o700 })
  const file = pathIn(home, '.auth/host')
  if (!existsSync(file)) {
    try { writeFileSync(file, 'urn:uuid:' + randomUUID(), { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (!existsSync(file)) throw error }
  }
  const id = readFileSync(file, 'utf8').trim()
  if (!/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new Error('Couldn’t read this installation’s ChatGPT ID.')
  return id.slice(9)
}

export async function exchange(home: string, id: SignIn, input: Interaction | OAuthCredential) {
  const interaction = 'type' in input ? undefined : input
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(interaction ? 300_000 : 35_000),
    ...(interaction ? [interaction.signal] : [])])
  signal.throwIfAborted()
  const worker = new Worker(new URL(import.meta.url.endsWith('.ts') ? './oauth.ts' : './oauth.js', import.meta.url), {
    workerData: { id, device: id === 'chatgpt' && interaction ? deviceId(home) : undefined,
      refresh: interaction ? undefined : input },
    env: { PI_OAUTH_CALLBACK_HOST: '127.0.0.1' },
  })
  const failed = interaction ? 'Couldn’t sign in. Try again.'
    : 'Couldn’t refresh ChatGPT. Check your connection or sign in again.'
  try {
    return await new Promise<OAuthCredential>((resolve, reject) => {
      const fail = () => reject(new Error(failed))
      signal.addEventListener('abort', () => reject(new Error(interaction ? 'Sign-in cancelled or timed out.' : failed)), { once: true })
      worker.once('error', fail)
      worker.once('exit', fail)
      worker.on('message', ({ url, credential, failure }) => {
        if (url && interaction) {
          try {
            interaction.open(url)
            void interaction.paste(signal).then(value => {
              if (!signal.aborted) worker.postMessage(value)
            }, fail)
          } catch { fail() }
        } else if (credential) resolve(credential)
        else if (failure === 'expired') reject(new Expired())
        else if (failure === 'ineligible') reject(new Error(ineligible))
        else if (failure === 'permission') reject(new Error('ChatGPT plan usage wasn’t approved. Sign in again and allow plan usage.'))
        else if (failure === 'port') reject(new Error('Port 1455 is busy. Finish any other sign-in, then try again.'))
        else if (failure === 'redirect') reject(new Error('Start again and paste the full final redirect URL.'))
        else fail()
      })
    })
  } finally {
    stop.abort()
    await worker.terminate()
  }
}
