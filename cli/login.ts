import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { chatGPT, credentialFile, exchange, type Interaction, type SignIn } from '@alrai/ai'
import { usageURL } from '@alrai/ai/catalog'

function terminal(controller: AbortController): Interaction {
  return {
    signal: controller.signal,
    open(url) {
      process.stderr.write('Open this link to approve Alrai:\n' + url + '\n' +
        'On another device, copy the final redirect URL even if the page won’t load.\n' +
        'Paste it here and press Enter (input hidden). Keep this URL private. Ctrl+C cancels.\n')
    },
    paste(signal) {
      return new Promise(resolve => {
        const silent = new Writable({ write(_chunk, _encoding, done) { done() } })
        const input = createInterface({ input: process.stdin, output: silent, terminal: !!process.stdin.isTTY })
        input.once('SIGINT', () => controller.abort())
        input.once('line', line => { input.close(); resolve(line.trim()) })
        signal.addEventListener('abort', () => input.close(), { once: true })
      })
    },
  }
}

export async function account(home: string, id: SignIn, login: boolean, json: boolean) {
  const plan = chatGPT(home)
  const router = credentialFile(home, 'openrouter')
  if (!login) {
    if (id === 'openrouter') router.remove()
    else if (!await plan.logout()) {
      throw new Error('Signed out here. Couldn’t confirm remote sign-out. Disconnect Alrai in ChatGPT settings.')
    }
    return json ? JSON.stringify({ signedIn: false }) : 'Signed out on this computer.'
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  try {
    const input = terminal(controller)
    if (id === 'openrouter') {
      const credential = await exchange(home, id, input)
      await router.write({ access: credential.access })
      return json ? JSON.stringify({ signedIn: true }) : 'Signed in with OpenRouter. Set ALRAI_PROVIDER=openrouter to use it.'
    }
    const { names, choices } = await plan.login(input)
    if (json) return JSON.stringify({ signedIn: true, names, choices })
    return 'Signed in with ChatGPT. Set ALRAI_PROVIDER=chatgpt to use your plan for chat and memory.\n' +
      'Chat: ' + names.chat + ' · Memory: ' + names.memory + '\nAvailable models: ' + choices.map(m => m.id).join(', ') +
      '\nManage usage: ' + usageURL
  } finally { process.off('SIGINT', cancel) }
}
