import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome, localDay, now } from '@alrai/kit'
import { describe, type Add, type Change } from '../calendar.ts'
import { manifest, planner } from '../index.ts'

const home = dataHome()
const server = new Server({ name: manifest.id, version: manifest.version }, { capabilities: { tools: {} } })

// Only publish the tool subset. The member's approve and cancel commands stay private.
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
  const request = planner(home, { command: 'propose', change })
  const { id, before, after } = request
  const summary = change.command + ': ' + [before, after].map(item => item && describe(item)).filter(Boolean).join(' → ')
  const elicitation = server.getClientCapabilities()?.elicitation
  if (!elicitation || ('url' in elicitation && !('form' in elicitation))) {
    return text({ pending: id, summary, message: 'No change made. The member can approve or cancel in Alrai or the Planner CLI.' })
  }
  // Approval belongs to the member. Never expose an approve tool to the model.
  const reply = await server.elicitInput({
    message: 'Approve this Planner change? ' + summary,
    requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Apply this change' } }, required: ['confirm'] },
  })
  if (reply.action === 'accept' && reply.content?.confirm === true)
    return text({ applied: planner(home, { command: 'approve', id }) })
  planner(home, { command: 'cancel', id })
  return text({ cancelled: true })
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const { name, arguments: args = {} } = params
    const spec = tools.find(t => t.name === name)
    if (!spec || Object.keys(args).some(key => !Object.hasOwn(spec.inputSchema.properties!, key)) ||
        spec.inputSchema.required?.some(key => args[key] === undefined)) throw new Error('Check the Planner command and its fields.')
    const key = { id: args.id as string, occurrence: args.occurrence as string | undefined }
    switch (name) {
      case 'today': return text({ day: localDay(now(home)), items: planner(home, { command: name }) })
      case 'list': return text(planner(home, { command: name, from: args.from as string, to: args.to as string | undefined }))
      case 'search': return text(planner(home, { command: name, query: args.query as string }))
      case 'add': return await propose({ command: name, fields: args as Add })
      case 'edit': return await propose({ command: name, id: key.id, fields: { title: args.title as string } })
      case 'move': return await propose({ command: name, ...key, day: args.day as string, time: args.time as string | undefined })
      case 'delete':
      case 'done': return await propose({ command: name, ...key })
      default: throw new Error('Unknown Planner command.')
    }
  } catch (error) {
    return { ...text({ error: error instanceof Error ? error.message : 'Planner could not finish this action.' }), isError: true }
  }
})

await server.connect(new StdioServerTransport())
