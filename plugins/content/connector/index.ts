import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome } from '@alrai/kit'
import { content, manifest, type CalendarQuery, type Change, type List } from '../index.ts'

const home = dataHome()
const server = new Server({ name: manifest.id, version: manifest.version }, { capabilities: { tools: {} } })

// Only the member can approve or cancel. The model sees reads and proposals.
const tools: Tool[] = Object.entries(manifest.commands).filter(([, spec]) => spec.tool)
  .map(([name, spec]) => ({
    name, description: spec.description,
    inputSchema: { type: 'object', properties: spec.arguments, required: spec.required, additionalProperties: false },
    annotations: { readOnlyHint: !spec.requiresApproval },
  }))
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

async function propose(change: Change) {
  const { id, summary, reused } = content(home, { command: 'propose', change })
  const pending = () => text({ pending: id, summary,
    message: 'No change made. Ask the member to run alrai content pending to review the request before approving or cancelling it.' })
  const elicitation = server.getClientCapabilities()?.elicitation
  if (reused || !elicitation || ('url' in elicitation && !('form' in elicitation))) return pending()
  const reply = await server.elicitInput({
    message: 'Approve this Content Studio change?\n' + summary,
    requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Apply this change' } }, required: ['confirm'] },
  }, { timeout: 15 * 60_000 }).catch(() => undefined)
  if (!reply) return pending()
  if (reply.action === 'accept' && reply.content?.confirm === true)
    return text({ applied: content(home, { command: 'approve', id }) })
  return text(content(home, { command: 'cancel', id }))
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const { name, arguments: args = {} } = params
    const tool = tools.find(t => t.name === name)
    if (!tool || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties!, key)) ||
        tool.inputSchema.required?.some(key => args[key] === undefined))
      throw new Error('Check the Content Studio command and its fields.')
    const input = { ...args, command: name }
    if (!tool.annotations?.readOnlyHint) return await propose(input as Change)
    switch (name) {
      case 'ideas':
      case 'pieces':
      case 'trash': return text(content(home, input as List))
      case 'calendar': return text(content(home, input as CalendarQuery))
      case 'script': return text(content(home, { command: name, id: args.id as string }))
      default: throw new Error('Unknown Content Studio command.')
    }
  } catch (error) {
    return { ...text({ error: error instanceof Error ? error.message : 'Content Studio could not finish this action.' }), isError: true }
  }
})

await server.connect(new StdioServerTransport())
