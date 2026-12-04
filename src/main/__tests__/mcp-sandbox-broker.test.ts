import { createConnection } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const transportState = vi.hoisted(() => ({ close: vi.fn<() => Promise<void>>(), args: [] as string[], token: 0 }))
vi.mock('node:crypto', async (original) => ({
  ...await original<typeof import('node:crypto')>(),
  // Distinct tokens with the same prefix expose port selection based on token
  // hashes deterministically; the OS must allocate the endpoints independently.
  randomUUID: () => `11111111-1111-4111-8111-${String(++transportState.token).padStart(12, '0')}`,
}))
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: class {
    stderr = null
    constructor(options: { args: string[] }) { transportState.args = options.args }
    close() { return transportState.close() }
  },
}))
import { DEFAULT_MCP_SANDBOX_PROFILE } from '../../shared/mcp-sandbox'
import {
  getMcpSandboxProxyConfig,
  getMcpSandboxSessionCount,
  createSandboxedMcpTransport,
  shutdownMcpSandboxBroker,
} from '../mcp-sandbox'

beforeEach(() => { transportState.close.mockReset().mockResolvedValue(undefined) })

async function claimSession(endpoint: string, token: string): Promise<() => Promise<void>> {
  const [host, rawPort] = endpoint.split(':')
  const port = Number(rawPort)
  return await new Promise<() => Promise<void>>((resolve, reject) => {
    const socket = createConnection({ host, port })
    let response = ''
    socket.once('error', reject)
    socket.once('connect', () => socket.write(`${JSON.stringify({ type: 'hello', token })}\n`))
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8')
      if (!response.includes('\n')) return
      try {
        expect(JSON.parse(response)).toMatchObject({ type: 'launch', protocolVersion: 1 })
        resolve(() => new Promise<void>((closeResolve) => {
          socket.once('close', closeResolve)
          socket.end()
        }))
      } catch (error) {
        reject(error)
      }
    })
  })
}

afterEach(async () => {
  await shutdownMcpSandboxBroker()
})

describe('MCP sandbox broker lifecycle', () => {
  it('publishes distinct, listening loopback endpoints for simultaneous sessions', async () => {
    const proxies = await Promise.all([0, 1].map(() => getMcpSandboxProxyConfig({ command: 'node.exe', args: [], env: {} })))
    expect(new Set(proxies.map((proxy) => proxy.args[1])).size).toBe(2)
    expect(proxies.every((proxy) => /^127\.0\.0\.1:\d+$/.test(proxy.args[1]))).toBe(true)
    const close = await Promise.all(proxies.map((proxy) => claimSession(proxy.args[1], proxy.args[3])))
    await Promise.all(close.map((finish) => finish()))
  })

  it('does not let a rejected connection close a subsequently authenticated helper', async () => {
    const cleanup = vi.fn()
    const proxy = await getMcpSandboxProxyConfig({ command: 'node.exe', args: [], env: {}, cleanup })
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection(Number(proxy.args[1].split(':')[1]), '127.0.0.1')
      let response = ''
      socket.once('error', reject)
      socket.once('connect', () => socket.write('{"type":"hello","token":"invalid-token"}\n'))
      socket.on('data', (chunk) => { response += chunk.toString() })
      socket.once('close', () => {
        try { expect(JSON.parse(response)).toEqual({ type: 'error', error: 'unauthorized sandbox session' }); resolve() }
        catch (error) { reject(error) }
      })
    })
    const close = await claimSession(proxy.args[1], proxy.args[3])
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(cleanup).not.toHaveBeenCalled()
    expect(getMcpSandboxSessionCount()).toBe(1)
    await close()
  })

  it('waits for an SDK-initiated transport close before releasing private files', async () => {
    let finish!: () => void
    transportState.close.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    const cleanup = vi.fn()
    const handle = await createSandboxedMcpTransport({ command: 'node.exe', args: [], env: {}, cleanup })
    await claimSession(transportState.args[1], transportState.args[3])
    const sdkClose = handle.transport.close()
    const brokerClose = handle.close()
    try {
      await Promise.resolve()
      expect(transportState.close).toHaveBeenCalledOnce()
      expect(cleanup).not.toHaveBeenCalled()
    } finally {
      finish()
      await Promise.all([sdkClose, brokerClose])
    }
    expect(cleanup).toHaveBeenCalledOnce()
  })
  it('waits for shared cleanup when shutdown overlaps a Windows file lock', async () => {
    const cleanup = vi.fn(() => {
      if (cleanup.mock.calls.length < 3) throw Object.assign(new Error('profile still in use'), { code: 'EBUSY' })
    })
    const proxy = await getMcpSandboxProxyConfig({ command: 'node.exe', args: [], env: {}, cleanup })
    await claimSession(proxy.args[1], proxy.args[3])
    await Promise.all([shutdownMcpSandboxBroker(), shutdownMcpSandboxBroker()])
    expect(cleanup).toHaveBeenCalledTimes(3)
    expect(getMcpSandboxSessionCount()).toBe(0)
  })

  it('reports permanent cleanup failures and releases the broker session', async () => {
    const cleanup = vi.fn(() => { throw Object.assign(new Error('broken cleanup'), { code: 'EINVAL' }) })
    const proxy = await getMcpSandboxProxyConfig({ command: 'node.exe', args: [], env: {}, cleanup })
    await claimSession(proxy.args[1], proxy.args[3])
    await expect(shutdownMcpSandboxBroker()).rejects.toThrow('broken cleanup')
    expect(cleanup).toHaveBeenCalledOnce()
    expect(getMcpSandboxSessionCount()).toBe(0)
  })

  it('does not release managed-runtime files immediately after the helper claims its descriptor', async () => {
    const cleanup = vi.fn()
    const proxy = await getMcpSandboxProxyConfig({
      command: 'node.exe',
      args: [],
      env: {},
      profile: { ...DEFAULT_MCP_SANDBOX_PROFILE, network: 'allowed', childProcesses: 'allowed', filesystem: [] },
      cleanup,
    })
    const endpoint = proxy.args[1]
    const token = proxy.args[3]

    const closeControlConnection = await claimSession(endpoint, token)
    await new Promise((resolve) => setTimeout(resolve, 150))

    expect(getMcpSandboxSessionCount()).toBe(1)
    expect(cleanup).not.toHaveBeenCalled()

    await closeControlConnection()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(cleanup).toHaveBeenCalledOnce()
    expect(getMcpSandboxSessionCount()).toBe(0)
  })
})
