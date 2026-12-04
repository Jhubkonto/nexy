import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('child_process', () => ({ spawn: vi.fn() }))
vi.mock('../deferred-callbacks', () => ({
  createDeferredCallback: vi.fn(() => ({ id: 'callback-1' })),
  resolveDeferredCallback: vi.fn().mockResolvedValue(true),
}))

import { spawn } from 'child_process'
import { createDeferredCallback, resolveDeferredCallback } from '../deferred-callbacks'
import { startDeferMcpBridge, type DeferMcpBridge } from '../defer-mcp-bridge'

const originalPlatform = process.platform
let bridge: DeferMcpBridge | undefined

function fakeProcess(pid: number) {
  const child = Object.assign(new EventEmitter(), {
    pid,
    killed: false,
    exitCode: null as number | null,
    signalCode: null as string | null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn((_signal?: string) => {
      child.killed = true
      child.signalCode = 'SIGTERM'
      queueMicrotask(() => child.emit('close', null))
      return true
    }),
    unref: vi.fn(),
  })
  return child
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})

afterEach(() => {
  bridge?.close()
  bridge = undefined
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

async function runCommand(timeoutMs?: number) {
  bridge = await startDeferMcpBridge({ conversationId: 'conversation-1', cwd: process.cwd() })
  const response = await fetch(`http://127.0.0.1:${bridge.server.env.NEXY_DEFER_BRIDGE_PORT}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bridge-Secret': bridge.server.env.NEXY_DEFER_BRIDGE_SECRET },
    body: JSON.stringify({ toolName: 'run_and_notify', args: { command: 'long-running-command', label: 'job', timeoutMs } }),
  })
  return response.json()
}

describe('deferred Windows process termination', () => {
  it.each(['denied', 'missing'] as const)('falls back to direct termination when taskkill is %s', async (failure) => {
    const child = fakeProcess(101)
    const killer = fakeProcess(102)
    vi.mocked(spawn).mockImplementation((command) => {
      if (command === 'taskkill') {
        queueMicrotask(() => {
          if (failure === 'missing') killer.emit('error', new Error('spawn taskkill ENOENT'))
          killer.emit('close', failure === 'missing' ? -2 : 1)
        })
        return killer as unknown as ReturnType<typeof spawn>
      }
      if (command === 'powershell.exe') {
        const fallback = fakeProcess(103)
        queueMicrotask(() => fallback.emit('close', 0))
        return fallback as unknown as ReturnType<typeof spawn>
      }
      return child as unknown as ReturnType<typeof spawn>
    })

    expect(await runCommand(10)).toMatchObject({ success: true })
    await vi.waitFor(() => expect(resolveDeferredCallback).toHaveBeenCalledTimes(1))
    expect(spawn).toHaveBeenCalledWith('taskkill', ['/pid', '101', '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    expect(spawn).toHaveBeenCalledWith('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', expect.any(String)], { windowsHide: true, stdio: 'ignore' })
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    expect(resolveDeferredCallback).toHaveBeenCalledWith('process', expect.any(String), expect.objectContaining({ status: 'timeout' }))
  })

  it('terminates the child if callback registration fails and taskkill is denied', async () => {
    const child = fakeProcess(101)
    const killer = fakeProcess(102)
    vi.mocked(spawn).mockImplementation((command) => {
      if (command === 'taskkill') {
        queueMicrotask(() => killer.emit('close', 1))
        return killer as unknown as ReturnType<typeof spawn>
      }
      if (command === 'powershell.exe') {
        const fallback = fakeProcess(103)
        queueMicrotask(() => fallback.emit('close', 0))
        return fallback as unknown as ReturnType<typeof spawn>
      }
      return child as unknown as ReturnType<typeof spawn>
    })
    vi.mocked(createDeferredCallback).mockImplementationOnce(() => { throw new Error('registration failed') })

    expect(await runCommand()).toMatchObject({ success: false, error: 'registration failed' })
    await vi.waitFor(() => expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM'))
    expect(resolveDeferredCallback).not.toHaveBeenCalled()
  })

  it('uses tree termination without a direct fallback when taskkill succeeds', async () => {
    const child = fakeProcess(101)
    const killer = fakeProcess(102)
    vi.mocked(spawn).mockImplementation((command) => {
      if (command === 'taskkill') {
        queueMicrotask(() => {
          killer.emit('close', 0)
          child.exitCode = 1
          child.emit('close', 1)
        })
        return killer as unknown as ReturnType<typeof spawn>
      }
      return child as unknown as ReturnType<typeof spawn>
    })

    expect(await runCommand(10)).toMatchObject({ success: true })
    await vi.waitFor(() => expect(resolveDeferredCallback).toHaveBeenCalledTimes(1))
    expect(child.kill).not.toHaveBeenCalled()
    expect(resolveDeferredCallback).toHaveBeenCalledWith('process', expect.any(String), expect.objectContaining({ status: 'timeout' }))
  })
})
