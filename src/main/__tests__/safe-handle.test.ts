import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { IpcChannels } from '../../shared/types'

/* ── Hoisted mocks ─────────────────────────────────────────── */
const { mockIpcMain } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    mockIpcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      }),
      _handlers: handlers
    }
  }
})

vi.mock('electron', () => ({
  ipcMain: mockIpcMain
}))

import { safeHandle, trustRenderer, validateSender } from '../safe-handle'

const TEST_CHANNELS = {
  register: 'tool:approval-response',
  success: 'app:get-settings',
  error: 'chat:send-message',
  unknown: 'conversation:list',
  async: 'agent:list',
  asyncErr: 'provider:list',
  args: 'mcp:list-tools',
  untrusted: 'window:minimize'
} as const satisfies Record<string, IpcChannels>

beforeEach(() => {
  vi.clearAllMocks()
})

async function invokeHandler(channel: IpcChannels, ...args: unknown[]): Promise<any> {
  const handler = mockIpcMain._handlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  const fakeEvent = makeEvent('file:///app/index.html')
  return handler(fakeEvent, ...args)
}

describe('safeHandle', () => {
  it('registers a handler on ipcMain.handle', () => {
    safeHandle(TEST_CHANNELS.register, () => 'ok')
    expect(mockIpcMain.handle).toHaveBeenCalledWith(TEST_CHANNELS.register, expect.any(Function))
  })

  it('returns handler result on success', async () => {
    safeHandle(TEST_CHANNELS.success, () => ({ data: 42 }))
    const result = await invokeHandler(TEST_CHANNELS.success)
    expect(result).toEqual({ data: 42 })
  })

  it('returns { error } on thrown Error', async () => {
    safeHandle(TEST_CHANNELS.error, () => {
      throw new Error('something broke')
    })
    const result = await invokeHandler(TEST_CHANNELS.error)
    expect(result).toEqual({ error: 'something broke' })
  })

  it('returns { error: "Unknown error" } for non-Error throws', async () => {
    safeHandle(TEST_CHANNELS.unknown, () => {
      throw 'string error'
    })
    const result = await invokeHandler(TEST_CHANNELS.unknown)
    expect(result).toEqual({ error: 'Unknown error' })
  })

  it('handles async handlers that resolve', async () => {
    safeHandle(TEST_CHANNELS.async, async () => {
      return { async: true }
    })
    const result = await invokeHandler(TEST_CHANNELS.async)
    expect(result).toEqual({ async: true })
  })

  it('catches async handler rejections', async () => {
    safeHandle(TEST_CHANNELS.asyncErr, async () => {
      throw new Error('async fail')
    })
    const result = await invokeHandler(TEST_CHANNELS.asyncErr)
    expect(result).toEqual({ error: 'async fail' })
  })

  it('passes event and args to the underlying handler', async () => {
    const spy = vi.fn((_event, a: string, b: number) => `${a}-${b}`)
    safeHandle(TEST_CHANNELS.args, spy)
    const result = await invokeHandler(TEST_CHANNELS.args, 'hello', 42)
    expect(result).toBe('hello-42')
    expect(spy).toHaveBeenCalledWith(expect.anything(), 'hello', 42)
  })
})

// ── validateSender ────────────────────────────────────────────────────────────

function makeEvent(url?: string, trusted = true): Electron.IpcMainInvokeEvent {
  const frame = url ? { url } : undefined
  const sender = { id: 1, mainFrame: frame } as unknown as Electron.WebContents
  if (trusted) trustRenderer(sender, 'file:///app/index.html')
  return { sender, senderFrame: frame } as Electron.IpcMainInvokeEvent
}

describe('validateSender', () => {
  it('accepts the registered main frame, including hash navigation', () => {
    expect(validateSender(makeEvent('file:///app/index.html'))).toBe(true)
    expect(validateSender(makeEvent('file:///app/index.html#chat'))).toBe(true)
  })
  it.each([undefined, 'file:///other/index.html', 'http://localhost:5173/',
    'http://localhost.attacker.invalid/', 'http://127.0.0.1.attacker.invalid/',
    'https://attacker.io/', 'data:text/html,test', 'invalid'])('rejects unexpected URL %s', (url) => {
    expect(validateSender(makeEvent(url))).toBe(false)
  })
  it('rejects unregistered windows and subframes with the correct URL', () => {
    expect(validateSender(makeEvent('file:///app/index.html', false))).toBe(false)
    const event = makeEvent('file:///app/index.html')
    expect(validateSender({ ...event, senderFrame: { url: event.senderFrame!.url } } as Electron.IpcMainInvokeEvent)).toBe(false)
  })
  it('accepts only the explicitly registered development URL', () => {
    const event = makeEvent('http://localhost:5173/')
    trustRenderer(event.sender, 'http://localhost:5173/')
    expect(validateSender(event)).toBe(true)
    Object.assign(event.senderFrame!, { url: 'http://localhost:5174/' })
    expect(validateSender(event)).toBe(false)
  })
})

describe('safeHandle — sender validation', () => {
  it('n3-7: rejects invocations from untrusted senders', async () => {
    safeHandle(TEST_CHANNELS.untrusted, () => 'secret')
    const handler = mockIpcMain._handlers.get(TEST_CHANNELS.untrusted)!
    const badEvent = { sender: { id: 2 }, senderFrame: { url: 'https://attacker.io/' } }
    const result = await handler(badEvent)
    expect(result).toEqual({ error: 'Unauthorized sender' })
  })
})
