import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { dataHome } from '@alrai/kit'
import { manifest, money, type Csv, type Write } from '../index.ts'
import { decimal } from '../engine/ledger.ts'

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

async function propose(change: Write) {
  const { id, summary, reused } = money(home, { command: 'propose', change })
  const pending = () => text({ pending: id, summary, message: 'No change made. The member can approve or cancel in Money.' })
  const elicitation = server.getClientCapabilities()?.elicitation
  if (reused || !elicitation || ('url' in elicitation && !('form' in elicitation))) return pending()
  // Only an interactive member response can approve. No decision tools are published.
  const reply = await server.elicitInput({
    message: 'Approve this Money change? ' + summary,
    requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Apply this change' } }, required: ['confirm'] },
  }, { timeout: 15 * 60_000 }).catch(() => undefined)
  if (!reply) return pending()
  if (reply.action === 'accept' && reply.content?.confirm === true)
    return text({ applied: money(home, { command: 'approve', id }) })
  return text(money(home, { command: 'cancel', id }))
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const { name, arguments: args = {} } = params
    const tool = tools.find(t => t.name === name)
    if (!tool || Object.hasOwn(args, 'command')) throw new Error('Check the Money command and its fields.')
    switch (name) {
      case 'list': return text(money(home, { ...args, command: name }).map(row =>
        ({ ...row, amount: decimal(row.amountMinor, row.currency) })))
      case 'totals': return text(money(home, { ...args, command: name }))
      case 'preview': return text(money(home, { ...args as Csv, command: name }))
      default: return await propose({ ...args, command: name } as Write)
    }
  } catch (error) {
    return { ...text({ error: error instanceof Error ? error.message : 'Money could not finish this action.' }), isError: true }
  }
})

await server.connect(new StdioServerTransport())
