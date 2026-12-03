import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createServer, type Server } from 'http'
import { diagnoseHermesEndpoints } from '../hermes-endpoint-diagnostics'

const directories: string[] = []
const servers: Server[] = []
function config(text: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'hermes-diagnostic-'))
  directories.push(directory)
  const file = join(directory, 'config.yaml')
  writeFileSync(file, text)
  return file
}
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('Hermes endpoint diagnostics', () => {
  it.each([200, 401, 403, 404, 503])('reports HTTP %s without sending credentials or following redirects', async (status) => {
    const calls: Array<{ url: string | undefined; authorization: string | undefined }> = []
    const server = createServer((request, response) => {
      calls.push({ url: request.url, authorization: request.headers.authorization })
      response.writeHead(status)
      response.end('private response must not be relayed')
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const url = `http://127.0.0.1:${address.port}/v1/`
    const result = await diagnoseHermesEndpoints('local', config(`model:\n  base_url: ${url}\n  api_key: SECRET\nauxiliary:\n  vision:\n    base_url: ${url}\n`))
    expect(result.checks).toHaveLength(2)
    expect(result.checks[0]).toMatchObject({ httpStatus: status, status: [401, 403].includes(status) ? 'authentication-required' : 'http-response' })
    expect(calls).toEqual([{ url: '/v1/models', authorization: undefined }])
    expect(JSON.stringify(result)).not.toMatch(/SECRET|private response/)
  })

  it('identifies malformed model and auxiliary URLs without leaking their contents', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const result = await diagnoseHermesEndpoints('local', config('model:\n  base_url: http://user:SECRET@localhost/v1\nauxiliary:\n  kanban_decomposer:\n    base_url: hhttp://localhost/v1\n'))
    expect(result.checks.map((check) => check.status)).toEqual(['invalid-configuration', 'invalid-configuration'])
    expect(result.checks[1].route).toBe('auxiliary.kanban_decomposer')
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain('SECRET')
  })

  it('reports unreachable and slow endpoints, with a ten-second deadline', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('private connection detail')), { once: true })
    })))
    // Use fake timers for AbortSignal.timeout as Node's implementation uses native timers.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(), ms)
      return controller.signal
    })
    try {
      const result = diagnoseHermesEndpoints('slow', config('model:\n  base_url: http://localhost:8001/v1\n'))
      await vi.advanceTimersByTimeAsync(10_000)
      expect((await result).checks[0]).toMatchObject({ status: 'unreachable' })
      expect(timeout).toHaveBeenCalledWith(10_000)
    } finally { timeout.mockRestore() }
  })

  it('returns a safe diagnosis for malformed YAML and missing explicit URLs', async () => {
    const malformed = await diagnoseHermesEndpoints('bad', config('model: [broken'))
    expect(malformed.checks[0].status).toBe('invalid-configuration')
    const missing = await diagnoseHermesEndpoints('default', config('model:\n  provider: anthropic\n'))
    expect(missing.checks[0].detail).toContain('No explicit base_url')
  })
})
