import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome } from '@alrai/kit'
import { deals, manifest, type Change, type Input } from '../index.ts'
import { DealsError } from '../engine/fields.ts'

const home = dataHome()
const server = new Server({ name: manifest.id, version: manifest.version }, { capabilities: { tools: {} } })

// Only overview and single-field contact lookups may return stored data.
// Full records, pending requests and approval controls stay private.
const tools: Tool[] = Object.entries(manifest.commands).filter(([, spec]) => spec.tool)
  .map(([name, spec]) => {
    const properties = name === 'client-add'
      ? { name: manifest.commands['client-add'].arguments.name, kind: manifest.commands['client-add'].arguments.kind }
      : spec.arguments
    return { name, description: spec.description,
      inputSchema: { type: 'object', properties, required: spec.required, additionalProperties: false },
      annotations: { readOnlyHint: !spec.requiresApproval } }
  })

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))
server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
  try {
    const { name, arguments: args = {} } = params
    const tool = tools.find(t => t.name === name)
    if (!tool || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties!, key)))
      throw new DealsError('Check the Deals & clients command and its fields.')
    if (name === 'overview' || name === 'contact') return text(deals(home, { ...args, command: name } as Input))
    const change = { ...args, command: name } as Change
    const { id } = deals(home, { command: 'propose', change })
    return text({ pending: id, message: 'No change made. Review it locally with alrai deals pending, then approve or cancel.' })
  } catch (error) {
    return { ...text({ error: error instanceof DealsError ? error.message : 'Deals & clients could not finish this action.' }), isError: true }
  }
})

await server.connect(new StdioServerTransport())
