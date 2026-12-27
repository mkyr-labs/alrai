export const planLimit = "Your ChatGPT plan's limit is reached. Wait for it to reset or pick another AI in Settings."
export const usageURL = 'https://chatgpt.com/settings/usage'
export const signIns = ['chatgpt', 'openrouter'] as const

export const apiProviders = {
  openai: {
    name: 'OpenAI', env: 'OPENAI_API_KEY', keys: 'https://platform.openai.com/api-keys',
    chat: 'gpt-5.4-mini', memory: 'gpt-5.4-nano',
  },
  anthropic: {
    name: 'Anthropic', env: 'ANTHROPIC_API_KEY', keys: 'https://platform.claude.com/keys/api-keys',
    chat: 'claude-sonnet-5-6', memory: 'claude-haiku-5-5',
  },
  openrouter: {
    name: 'OpenRouter', env: 'OPENROUTER_API_KEY', keys: 'https://openrouter.ai/settings/keys',
    chat: 'openai/gpt-5.4-mini', memory: 'openai/gpt-5.4-nano',
  },
} as const

export type ApiId = keyof typeof apiProviders
export type ModelNames = { chat: string, memory: string }
export function isApi(id: string): id is ApiId {
  return typeof id === 'string' && Object.hasOwn(apiProviders, id)
}
