import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome } from '@alrai/kit'
import { brief, manifest, type Change } from '../index.ts'

const home = dataHome()
const server = new Server({ name: manifest.id, version: manifest.version }, { capabilities: { tools: {} } })
const tools: Tool[] = Object.entries(manifest.commands).filter(([, spec]) => spec.tool)
  .map(([name, spec]) => ({
    name, description: spec.description,
    inputSchema: { type: 'object', properties: spec.arguments, required: spec.required, additionalProperties: false },
    annotations: { readOnlyHint: 'readOnly' in spec && spec.readOnly },
  }))
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

async function propose(change: Change) {
  const { id, summary, reused } = brief(home, { command: 'propose', change })
  const pending = () => text({ pending: id, summary,
    message: 'No change made. Approve or cancel in Alrai or the Daily brief CLI.' })
  const form = server.getClientCapabilities()?.elicitation
  if (reused || !form || ('url' in form && !('form' in form))) return pending()
  const reply = await server.elicitInput({
    message: summary + '?',
    requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Apply this change' } }, required: ['confirm'] },
  }, { timeout: 15 * 60_000 }).catch(() => undefined)
  if (!reply) return pending()
  if (reply.action === 'accept' && reply.content?.confirm === true)
    return text({ applied: brief(home, { command: 'approve', id }) })
  return text(brief(home, { command: 'cancel', id }))
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const { name, arguments: args = {} } = params
    const spec = tools.find(t => t.name === name)
    if (!spec || Object.keys(args).some(key => !Object.hasOwn(spec.inputSchema.properties!, key)) ||
        spec.inputSchema.required?.some(key => args[key] === undefined)) throw new Error('Check the Daily brief command and its fields.')
    switch (name) {
      case 'show': return text(brief(home, { command: name, day: args.day as string | undefined }))
      case 'history': return text(brief(home, { command: name }))
      case 'settings': return text(brief(home, { command: name }))
      case 'today': {
        const page = brief(home, { command: 'show' })
        return page ? text(page) : await propose({ command: name })
      }
      case 'configure': return await propose({ ...args, command: name } as Change)
      default: throw new Error('Unknown Daily brief command.')
    }
  } catch (error) {
    return { ...text({ error: error instanceof Error ? error.message : 'Daily brief could not finish this action.' }), isError: true }
  }
})

await server.connect(new StdioServerTransport())
