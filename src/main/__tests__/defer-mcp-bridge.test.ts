import { afterEach, describe, expect, it, vi } from 'vitest'

// ─── Hoisted mocks ──────────────────────────────────────────────────────

const state = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
}))

vi.mock('../deferred-callbacks', () => ({
  createDeferredCallback: vi.fn((input: Record<string, unknown>) => {
    state.created.push(input)
    return { id: `cb-${state.created.length}`, status: 'pending', ...input }
  }),
  resolveDeferredCallback: vi.fn().mockResolvedValue(true),
}))

import { startDeferMcpBridge } from '../defer-mcp-bridge'
import { createDeferredCallback, resolveDeferredCallback } from '../deferred-callbacks'

const bridges: Array<{ close: () => void }> = []
// On Windows, block the shell on its open stdin without creating a descendant.
// This also exercises direct-child termination where taskkill /T is denied.
// POSIX uses a detached process group, so it can terminate the Node descendant too.
const WAIT_COMMAND = process.platform === 'win32'
  ? 'set /p NEXY_TEST_WAIT='
  : 'node -e "setTimeout(()=>{},30000)"'

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Process teardown here is inherently asynchronous (on Windows `killTree` shells out to
 * `taskkill`), so a fixed sleep turns into a load-dependent flake on a busy machine. Poll the
 * condition up to a generous deadline instead.
 */
async function waitUntil(predicate: () => boolean, timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await wait(50)
  }
  return predicate()
}

afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.close()
  state.created.length = 0
  vi.mocked(createDeferredCallback).mockClear()
  vi.mocked(resolveDeferredCallback).mockClear()
})

async function post(bridge: Awaited<ReturnType<typeof startDeferMcpBridge>>, path: string, body: unknown, secret = true) {
  const port = bridge.server.env.NEXY_DEFER_BRIDGE_PORT
  const bridgeSecret = bridge.server.env.NEXY_DEFER_BRIDGE_SECRET
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(secret ? { 'X-Bridge-Secret': bridgeSecret } : {}),
    },
    body: JSON.stringify(body),
  })
}

describe('nexy_defer MCP bridge', () => {
  it('exposes only run_and_notify and rejects unauthenticated requests', async () => {
    const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
    bridges.push(bridge)

    expect((await post(bridge, '/tools', {}, false)).status).toBe(403)
    const response = await post(bridge, '/tools', {})
    expect(await response.json()).toMatchObject({ tools: [{ name: 'run_and_notify' }] })
  })

  it('rejects a missing command without spawning anything', async () => {
    const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
    bridges.push(bridge)

    const response = await post(bridge, '/call', { toolName: 'run_and_notify', args: {} })
    expect(await response.json()).toMatchObject({ success: false })
    expect(createDeferredCallback).not.toHaveBeenCalled()
  })

  it('spawns the command, arms a deferred callback, and returns before the command finishes', async () => {
    const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd(), chainDepth: 1 })
    bridges.push(bridge)

    const response = await post(bridge, '/call', {
      toolName: 'run_and_notify',
      args: { command: 'exit 0', label: 'demo job' },
    })
    const json = await response.json() as { success: boolean; result: string }

    expect(json.success).toBe(true)
    expect(json.result).toContain('demo job')
    expect(createDeferredCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        triggerKind: 'process',
        label: 'demo job',
        chainDepth: 1,
      }),
    )

    await waitUntil(() => vi.mocked(resolveDeferredCallback).mock.calls.length > 0)
    expect(resolveDeferredCallback).toHaveBeenCalledWith(
      'process',
      expect.any(String),
      expect.objectContaining({ status: 'success', exitCode: 0 }),
    )
  })

  it('reports a nonzero exit as a failure with captured output', async () => {
    const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
    bridges.push(bridge)

    await post(bridge, '/call', { toolName: 'run_and_notify', args: { command: 'exit 3', label: 'bad job' } })
    await waitUntil(() => vi.mocked(resolveDeferredCallback).mock.calls.length > 0)

    expect(resolveDeferredCallback).toHaveBeenCalledWith(
      'process',
      expect.any(String),
      expect.objectContaining({ status: 'failure', exitCode: 3 }),
    )
  })

  it('kills the spawned process and reports the error if arming the callback fails', async () => {
    let capturedPid: number | undefined
    vi.mocked(createDeferredCallback).mockImplementationOnce((input) => {
      capturedPid = (input as { pid?: number }).pid
      throw new Error('chain depth exceeded')
    })
    const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
    bridges.push(bridge)

    const response = await post(bridge, '/call', {
      toolName: 'run_and_notify',
      args: { command: WAIT_COMMAND, label: 'x' },
    })
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining('chain depth exceeded') })

    // A rejected binding must not leave the process running unsupervised — nothing would ever
    // hear it finish. Confirm it actually died rather than just checking the HTTP response shape.
    expect(capturedPid).toBeGreaterThan(0)
    const isAlive = () => {
      try {
        process.kill(capturedPid!, 0)
        return true
      } catch {
        return false
      }
    }
    await waitUntil(() => !isAlive())
    expect(isAlive()).toBe(false)
  }, 15_000)

  it('kills the process and reports a timeout when timeoutMs elapses', async () => {
    let capturedPid: number | undefined
    vi.mocked(createDeferredCallback).mockImplementationOnce((input) => {
      capturedPid = (input as { pid?: number }).pid
      return { id: 'cb-timeout' } as never
    })
    const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
    bridges.push(bridge)

    await post(bridge, '/call', {
      toolName: 'run_and_notify',
      args: { command: WAIT_COMMAND, label: 'slow job', timeoutMs: 200 },
    })
    await waitUntil(() => vi.mocked(resolveDeferredCallback).mock.calls.length > 0)

    expect(resolveDeferredCallback).toHaveBeenCalledWith(
      'process',
      expect.any(String),
      expect.objectContaining({ status: 'timeout' }),
    )
    // Reporting a timeout is not enough: the timed-out command must not keep running.
    expect(capturedPid).toBeGreaterThan(0)
    const isAlive = () => {
      try {
        process.kill(capturedPid!, 0)
        return true
      } catch {
        return false
      }
    }
    await waitUntil(() => !isAlive())
    expect(isAlive()).toBe(false)
  }, 15_000)
})


it('uses the application terminal gate before launching a CLI deferred command', async () => {
  const execute = vi.fn().mockResolvedValue({ success: false, error: 'User declined command execution' })
  const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd(), execute })
  bridges.push(bridge)
  const args = { command: 'do not run', label: 'denied' }
  const response = await post(bridge, '/call', { toolName: 'run_and_notify', args })
  expect(await response.json()).toEqual({ success: false, error: 'User declined command execution' })
  expect(execute).toHaveBeenCalledExactlyOnceWith(args)
  expect(createDeferredCallback).not.toHaveBeenCalled()
})


it('reports a launch error once even when close follows the error event', async () => {
  const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: 'Z:/missing-nexy-job-directory' })
  bridges.push(bridge)
  await post(bridge, '/call', { toolName: 'run_and_notify', args: { command: 'echo test', label: 'launch error' } })
  await waitUntil(() => vi.mocked(resolveDeferredCallback).mock.calls.length > 0)
  await wait(50)
  expect(resolveDeferredCallback).toHaveBeenCalledTimes(1)
  expect(resolveDeferredCallback).toHaveBeenCalledWith('process', expect.any(String), expect.objectContaining({ status: 'failure', exitCode: null, detail: expect.stringContaining('ENOENT') }))
})

it('bounds command output and delivers completion after the bridge closes', async () => {
  const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
  bridges.push(bridge)
  await post(bridge, '/call', { toolName: 'run_and_notify', args: { command: `"${process.execPath}" -e "console.log('x'.repeat(25000))"`, label: 'output' } })
  bridge.close()
  await waitUntil(() => vi.mocked(resolveDeferredCallback).mock.calls.length > 0)
  const completion = vi.mocked(resolveDeferredCallback).mock.calls[0][2]
  expect(completion.status).toBe('success')
  expect(completion.detail!.length).toBeLessThanOrEqual(8000)
})

it.each([0, -1, 2147483648])('rejects invalid timeout %s before callback registration', async (timeoutMs) => {
  const bridge = await startDeferMcpBridge({ conversationId: 'conv-1', cwd: process.cwd() })
  bridges.push(bridge)
  const response = await post(bridge, '/call', { toolName: 'run_and_notify', args: { command: 'echo test', label: 'timeout', timeoutMs } })
  expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining('timeoutMs') })
  expect(createDeferredCallback).not.toHaveBeenCalled()
})
