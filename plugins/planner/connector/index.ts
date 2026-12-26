import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome, localDay, now } from '@alrai/kit'
import { colours, repeats, type Add, type Change, type Fields } from '../calendar.ts'
import { manifest, planner } from '../index.ts'

const home = dataHome()
const server = new Server({ name: manifest.id, version: manifest.version }, { capabilities: { tools: {} } })
const day = { type: 'string', description: 'Local YYYY-MM-DD' }
const time = { type: 'string', description: 'Local HH:MM (24 hour)' }
const target = { id: { type: 'string' }, occurrence: day }
const details = {
  title: { type: 'string' }, day, time, minutes: { type: 'integer', minimum: 1 },
  detail: { type: 'string' }, colour: { enum: colours }, repeat: { enum: repeats },
  reminder: { type: ['integer', 'null'], minimum: 0, maximum: 1440, description: 'Minutes before, or null for off' },
}

function tool(name: string, description: string, properties: Record<string, object>, required: string[] = []): Tool {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } }
}
const tools = [
  tool('today', 'Read today’s local date, events and to-dos.', {}),
  tool('list', 'Read events and to-dos over a date range, inclusive.', { from: day, to: day }, ['from']),
  tool('search', 'Find items by title or detail. Includes IDs for changes.', { query: { type: 'string' } }, ['query']),
  tool('add', 'Propose an event (time required) or to-do.', { ...details, kind: { enum: ['event','todo'] } }, ['title','kind','day']),
  tool('move', 'Propose moving one occurrence. Omit time to preserve it.', { ...target, day, time }, ['id','day']),
  tool('done', 'Propose completing one to-do.', target, ['id']),
  tool('delete', 'Propose deleting one occurrence.', target, ['id']),
]
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

function describe(item: Fields) {
  return [item.kind, item.title, item.day, item.time, item.minutes && item.minutes + ' minutes',
    item.repeat !== 'none' && item.repeat, item.reminder !== null && 'remind ' + item.reminder + ' minutes before',
    item.detail].filter(Boolean).join(' · ')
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
