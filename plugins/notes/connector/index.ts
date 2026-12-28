import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome } from '@alrai/kit'
import { manifest, notes, type Change } from '../index.ts'

const home = dataHome()
const server = new Server({ name: manifest.id, version: manifest.version }, { capabilities: { tools: {} } })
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
  const { id, summary, reused } = notes(home, { command: 'propose', change })
  const pending = () => text({ pending: id, summary, message: 'No change made. The member can approve or cancel in Alrai or the Notes CLI.' })
  const elicitation = server.getClientCapabilities()?.elicitation
  if (reused || !elicitation || ('url' in elicitation && !('form' in elicitation))) return pending()
  // Approval belongs to the member. Never expose an approve tool to the model.
  const reply = await server.elicitInput({
    message: 'Approve this Notes change?\n' + summary,
    requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Apply this change' } }, required: ['confirm'] },
  }, { timeout: 15 * 60_000 }).catch(() => undefined)
  if (!reply) return pending()
  if (reply.action === 'accept' && reply.content?.confirm === true)
    return text({ applied: notes(home, { command: 'approve', id }) })
  notes(home, { command: 'cancel', id })
  return text({ cancelled: true })
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const { name, arguments: args = {} } = params
    const tool = tools.find(t => t.name === name)
    if (!tool || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties!, key)))
      throw new Error('Check the Notes command and its fields.')
    switch (name) {
      case 'list': return text(notes(home, { command: name, ...args }))
      case 'search': return text(notes(home, { command: name, query: args.query as string, ...args }))
      case 'read': return text(notes(home, { command: name, id: args.id as string, ...args }))
      default: return await propose({ command: name, ...args } as Change)
    }
  } catch (error) {
    return { ...text({ error: error instanceof Error ? error.message : 'Notes could not finish this action.' }), isError: true }
  }
})

await server.connect(new StdioServerTransport())
