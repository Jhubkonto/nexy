import { createServer } from 'http'
import { createHash, randomBytes } from 'crypto'
import { join } from 'path'
import { nodeWorkerCommand, nodeWorkerEnv } from './node-worker-launch'
import type { ToolDefinition } from './provider-types'
import type { InlineHandler } from './chat-context-builder'

export async function startContextMcpBridge(tools: ToolDefinition[], handlers: Map<string, InlineHandler>) {
  const secret = randomBytes(24).toString('hex')
  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (req.headers['x-bridge-secret'] !== secret) return send(403, { error: 'Forbidden' })
    if (req.method !== 'POST') return send(405, { error: 'POST required' })
    if (req.url === '/tools') return send(200, { tools: tools.map((tool) => ({ name: tool.function.name, description: tool.function.description, inputSchema: tool.function.parameters })) })
    if (req.url !== '/call') return send(404, { error: 'Not found' })
    try {
      let raw = ''
      for await (const chunk of req) { raw += chunk.toString(); if (raw.length > 65536) return send(413, { error: 'Request too large' }) }
      const body = JSON.parse(raw)
      const handler = tools.some((tool) => tool.function.name === body.toolName) ? handlers.get(body.toolName) : undefined
      if (!handler) return send(404, { success: false, error: 'Tool unavailable' })
      return send(200, await handler(body.args && typeof body.args === 'object' ? body.args : {}))
    } catch (error) { send(400, { success: false, error: error instanceof Error ? error.message : String(error) }) }
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw new Error('Context bridge failed to start') }
  server.unref()
  const bridge = {
    server: { id: 'nexy-context', key: 'nexy_context', command: nodeWorkerCommand(),
      args: [join(__dirname, 'skill-save-mcp-worker.cjs')],
      env: nodeWorkerEnv({ NEXY_SKILL_BRIDGE_PORT: String(address.port), NEXY_SKILL_BRIDGE_SECRET: secret, NEXY_BRIDGE_NAME: 'nexy-context', NEXY_CONTEXT_SCHEMA_REVISION: '' }) },
    allowedTools: tools.map((tool) => `mcp__nexy_context__${tool.function.name}`),
    update: (nextTools: ToolDefinition[], nextHandlers: Map<string, InlineHandler>) => {
      tools = nextTools
      handlers = nextHandlers
      bridge.allowedTools = tools.map((tool) => `mcp__nexy_context__${tool.function.name}`)
      bridge.server.env.NEXY_CONTEXT_SCHEMA_REVISION = createHash('sha256').update(JSON.stringify(tools)).digest('hex')
    },
    deactivate: () => { handlers = new Map() },
    close: () => { server.close(); server.closeAllConnections() },
  }
  bridge.update(tools, handlers)
  return bridge
}

type ContextBridge = Awaited<ReturnType<typeof startContextMcpBridge>>
const sessions = new Map<string, { bridge: ContextBridge; timer?: ReturnType<typeof setTimeout> }>()

/** Keep the MCP endpoint stable for a live Hermes session, with fresh turn-scoped handlers. */
export async function acquireContextMcpBridge(tools: ToolDefinition[], handlers: Map<string, InlineHandler>, sessionKey?: string): Promise<ContextBridge> {
  if (!sessionKey) return startContextMcpBridge(tools, handlers)
  let entry = sessions.get(sessionKey)
  if (!entry) { entry = { bridge: await startContextMcpBridge(tools, handlers) }; sessions.set(sessionKey, entry) }
  if (entry.timer) clearTimeout(entry.timer)
  entry.bridge.update(tools, handlers)
  const active = entry
  return { ...entry.bridge, close: () => {
    active.bridge.deactivate()
    active.timer = setTimeout(() => { active.bridge.close(); sessions.delete(sessionKey) }, 10 * 60 * 1000)
    active.timer.unref()
  } }
}
