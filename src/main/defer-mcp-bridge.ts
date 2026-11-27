import { createServer, type Server } from 'http'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { nodeWorkerCommand, nodeWorkerEnv } from './node-worker-launch'
import { deferredJobTool, runDeferredJob, type DeferredJobOptions } from './deferred-jobs'

export type DeferMcpBridgeOptions = DeferredJobOptions & {
  /** Application turns use the same capability, approval and cwd checks as provider tools. */
  execute?: (args: Record<string, unknown>) => Promise<{ success: boolean; result?: string; error?: string }>
}

export interface DeferMcpBridge {
  server: { id: string; key: string; command: string; args: string[]; env: Record<string, string>; cwd?: string }
  allowedTool: string
  close: () => void
}

function readJson(req: import('http').IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 1_000_000) reject(new Error('Request body is too large'))
    })
    req.on('end', () => {
      try { resolve(JSON.parse(raw) as Record<string, unknown>) }
      catch { reject(new Error('Invalid JSON')) }
    })
    req.on('error', reject)
  })
}

export function startDeferMcpBridge(options: DeferMcpBridgeOptions): Promise<DeferMcpBridge> {
  const secret = randomBytes(24).toString('hex')
  return new Promise((resolve, reject) => {
    const server: Server = createServer(async (req, res) => {
      const send = (status: number, value: unknown) => {
        const body = JSON.stringify(value)
        res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
        res.end(body)
      }
      if (req.headers['x-bridge-secret'] !== secret) return send(403, { error: 'Forbidden' })
      try {
        const body = await readJson(req)
        if (req.url === '/tools') {
          return send(200, { tools: [deferredJobTool] })
        }
        if (req.url !== '/call') return send(404, { error: 'Not found' })
        if (body.toolName !== 'run_and_notify') return send(400, { success: false, error: 'Unknown defer bridge tool' })

        const args = typeof body.args === 'object' && body.args !== null ? body.args as Record<string, unknown> : {}
        return send(200, options.execute ? await options.execute(args) : runDeferredJob(options, args))
      } catch (error) {
        send(500, { success: false, error: error instanceof Error ? error.message : String(error) })
      }
    })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Failed to start defer MCP bridge'))
        return
      }
      resolve({
        server: {
          id: 'nexy-defer',
          key: 'nexy_defer',
          command: nodeWorkerCommand(),
          args: [join(__dirname, 'defer-mcp-worker.cjs')],
          env: nodeWorkerEnv({ NEXY_DEFER_BRIDGE_PORT: String(address.port), NEXY_DEFER_BRIDGE_SECRET: secret }),
        },
        allowedTool: 'mcp__nexy_defer__run_and_notify',
        close: () => server.close(),
      })
    })
  })
}
