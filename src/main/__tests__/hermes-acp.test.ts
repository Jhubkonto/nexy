import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSpawn, mockResolve, mockListProfiles, mockResolveHermesRoot } = vi.hoisted(() => ({
  mockSpawn: vi.fn(),
  mockResolve: vi.fn(() => 'C:\\hermes.exe'),
  mockListProfiles: vi.fn(() => [{ name: 'default', isDefault: true }, { name: 'coder' }]),
  mockResolveHermesRoot: vi.fn(() => 'C:\\Users\\test\\.hermes'),
}))
vi.mock('child_process', async (importOriginal) => ({ ...(await importOriginal<typeof import('child_process')>()), spawn: mockSpawn }))
vi.mock('../cli-adapters/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../cli-adapters/utils')>()),
  resolveCliPath: mockResolve,
}))
vi.mock('../cli-detection', () => ({ listHermesProfiles: mockListProfiles, resolveHermesRoot: mockResolveHermesRoot }))

import { HermesAcpAdapter } from '../cli-adapters/hermes-acp'
import * as hermesSettings from '../hermes-settings'

function makeProc() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter; stderr: EventEmitter; stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; destroyed: boolean }; killed: boolean; kill: ReturnType<typeof vi.fn>
  }
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.stdin = { write: vi.fn(), end: vi.fn(), destroyed: false }
  proc.killed = false
  proc.kill = vi.fn()
  return proc
}

function sendResponse(proc: ReturnType<typeof makeProc>, id: number, result: unknown) {
  proc.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

describe('Hermes ACP adapter', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('creates a fresh session for each user turn even when history revisions match', async () => {
    const first = makeProc(), second = makeProc()
    mockSpawn.mockReturnValueOnce(first).mockReturnValueOnce(second)
    const adapter = new HermesAcpAdapter()
    const req = { messages: [{ role: 'user' as const, content: 'text-only history and current task' }],
      cwd: 'C:\\workspace', model: 'default', conversationId: 'revision-test',
      continuity: { priorRevision: 'saved', currentPrompt: 'new task', currentImages: [], onSessionReady: (commit: (revision: string) => void) => commit('saved') } }
    for (const proc of [first, second]) {
      const request = adapter.send(undefined, req, () => {})
      await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
      sendResponse(proc, 1, { protocolVersion: 1 })
      await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
      sendResponse(proc, 2, { sessionId: proc === first ? 'first' : 'second' })
      await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))
      expect(JSON.parse(proc.stdin.write.mock.calls[2][0]).params.prompt[0].text).toContain('text-only history')
      sendResponse(proc, 3, { stopReason: 'end_turn' })
      await request
    }
    expect(mockSpawn).toHaveBeenCalledTimes(2)
    expect(first.stdin.end).toHaveBeenCalled()
    adapter.closeAll()
  })

  it('allows an executing tool to continue beyond ten minutes', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const chunks: string[] = []
    const request = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'work' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'long-turn',
    }, (chunk) => chunks.push(chunk))
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    vi.useFakeTimers()
    try {
      sendResponse(proc, 2, { sessionId: 'long-session' })
      await Promise.resolve()
      expect(proc.stdin.write).toHaveBeenCalledTimes(3)
      const result = request.then((value) => ({ value }), (error: Error) => ({ error }))
      // Installed Hermes emits a status-less tool_call only once execution begins.
      proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'long-tool' } } }) + '\n')
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1)
      proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'long-tool', status: 'completed' } } }) + '\n')
      proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Working' } } } }) + '\n')
      await vi.advanceTimersByTimeAsync(2)
      proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Finished' } } } }) + '\n')
      sendResponse(proc, 3, { stopReason: 'end_turn' })
      expect(await result).toEqual({ value: 'Finished' })
      expect(chunks).toEqual(['Finished'])
    } finally {
      vi.useRealTimers()
      adapter.closeAll()
    }
  })

  it('initializes a profile-bound session and streams text', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const chunks: string[] = []
    const events: unknown[] = []
    const request = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'hello' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c1', hermesProfile: 'coder',
    }, (chunk) => chunks.push(chunk), (event) => events.push(event))

    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    expect(JSON.parse(proc.stdin.write.mock.calls[0][0])).toMatchObject({ method: 'initialize', params: { protocolVersion: 1 } })
    sendResponse(proc, 1, { protocolVersion: 1, agentCapabilities: {} })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    expect(JSON.parse(proc.stdin.write.mock.calls[1][0])).toMatchObject({ method: 'session/new', params: { cwd: 'C:\\workspace' } })
    sendResponse(proc, 2, { sessionId: 's1' })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))
    proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hi' } } } }) + '\n')
    sendResponse(proc, 3, { stopReason: 'end_turn' })
    await expect(request).resolves.toBe('Hi')
    expect(chunks).toEqual(['Hi'])
    expect(JSON.parse(proc.stdin.write.mock.calls[0][0])).toMatchObject({ method: 'initialize' })
    expect(mockSpawn).toHaveBeenCalledWith('C:\\hermes.exe', ['--profile', 'coder', 'acp'], expect.objectContaining({ shell: false, env: expect.objectContaining({ HERMES_ACP_SKIP_CONFIGURED_MCP: '1' }) }))

    adapter.closeAll()
  })

  it('tolerates a stray non-JSON stdout line instead of failing the whole turn', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const chunks: string[] = []
    const request = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'hello' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c4',
    }, (chunk) => chunks.push(chunk), () => {})

    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    sendResponse(proc, 2, { sessionId: 's4' })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))
    // A library banner written to stdout instead of stderr — must not tear down the turn.
    proc.stdout.emit('data', 'WARNING: something noisy\n')
    proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hi' } } } }) + '\n')
    sendResponse(proc, 3, { stopReason: 'end_turn' })
    await expect(request).resolves.toBe('Hi')
    expect(chunks).toEqual(['Hi'])
  })

  it('falls back to default (no --profile) and warns when the stored profile is gone', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const events: unknown[] = []
    const request = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'hello' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c3', hermesProfile: 'ghost',
    }, () => {}, (event) => events.push(event))

    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    sendResponse(proc, 2, { sessionId: 's3' })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))
    sendResponse(proc, 3, { stopReason: 'end_turn' })
    await request
    expect(mockSpawn).toHaveBeenCalledWith('C:\\hermes.exe', ['acp'], expect.objectContaining({ shell: false }))
    expect(events).toContainEqual({ type: 'activity', label: 'Hermes profile "ghost" not found — using default' })
  })

  it('answers ACP permission requests through Nexy and cancels on abort', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const approved = vi.fn(async () => true)
    const abort = new AbortController()
    const request = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'run it' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c2', requestPermission: approved,
    }, () => {}, undefined, abort.signal)
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    sendResponse(proc, 2, { sessionId: 's2' })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))
    proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'session/request_permission', params: { toolCall: { toolCallId: 't1', title: 'terminal', rawInput: { command: 'echo hi' } }, options: [{ optionId: 'allow-once', kind: 'allow_once' }] } }) + '\n')
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(4))
    expect(approved).toHaveBeenCalledWith('terminal', { command: 'echo hi' })
    expect(JSON.parse(proc.stdin.write.mock.calls[3][0])).toMatchObject({ id: 9, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } })
    abort.abort()
    await vi.waitFor(() => expect(proc.stdin.write.mock.calls.some(([line]) => line.includes('session/cancel'))).toBe(true))
    proc.emit('close', null, 'SIGTERM')
    await expect(request).rejects.toThrow()
  })

  it('selects Hermes supplied deny option when Nexy declines permission', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const request = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'run it' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c-deny', requestPermission: async () => false,
    }, () => {})
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    sendResponse(proc, 2, { sessionId: 's-deny' })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))
    proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'session/request_permission', params: {
      toolCall: { title: 'terminal', rawInput: { command: 'rm -rf' } },
      options: [{ optionId: 'allow-session', kind: 'allow_session' }, { optionId: 'deny', kind: 'deny' }],
    } }) + '\n')
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(4))
    expect(JSON.parse(proc.stdin.write.mock.calls[3][0])).toMatchObject({ id: 9, result: { outcome: { outcome: 'selected', optionId: 'deny' } } })
    sendResponse(proc, 3, { stopReason: 'end_turn' })
    await expect(request).resolves.toBe('')
  })

  it('recreates instead of retaining a session after its security context changes', async () => {
    const first = makeProc()
    const second = makeProc()
    mockSpawn.mockReturnValueOnce(first).mockReturnValueOnce(second)
    const adapter = new HermesAcpAdapter()
    const firstTurn = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'one' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c-boundary', systemPrompt: 'safe', mcpServers: [],
    }, () => {})
    await vi.waitFor(() => expect(first.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(first, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(first.stdin.write).toHaveBeenCalledTimes(2))
    sendResponse(first, 2, { sessionId: 's-first' })
    await vi.waitFor(() => expect(first.stdin.write).toHaveBeenCalledTimes(3))
    sendResponse(first, 3, { stopReason: 'end_turn' })
    await firstTurn

    const secondTurn = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'two' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c-boundary', systemPrompt: 'changed', mcpServers: [],
    }, () => {})
    await vi.waitFor(() => expect(second.stdin.write).toHaveBeenCalledTimes(1))
    expect(first.stdin.end).toHaveBeenCalled()
    sendResponse(second, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(second.stdin.write).toHaveBeenCalledTimes(2))
    const sessionNew = JSON.parse(second.stdin.write.mock.calls[1][0])
    expect(sessionNew.params).toMatchObject({ cwd: 'C:\\workspace', model: 'default' })
    sendResponse(second, 2, { sessionId: 's-second' })
    await vi.waitFor(() => expect(second.stdin.write).toHaveBeenCalledTimes(3))
    sendResponse(second, 3, { stopReason: 'end_turn' })
    await expect(secondTurn).resolves.toBe('')
  })

  it('rejects overlapping turns in one conversation instead of corrupting ACP ordering', async () => {
    const proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const adapter = new HermesAcpAdapter()
    const first = adapter.send({} as never, {
      messages: [{ role: 'user', content: 'first' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c-busy',
    }, () => {})
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(1))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(2))
    sendResponse(proc, 2, { sessionId: 's-busy' })
    await vi.waitFor(() => expect(proc.stdin.write).toHaveBeenCalledTimes(3))

    await expect(adapter.send({} as never, {
      messages: [{ role: 'user', content: 'second' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'c-busy',
    }, () => {})).rejects.toThrow(/already processing/)

    sendResponse(proc, 3, { stopReason: 'end_turn' })
    await expect(first).resolves.toBe('')
  })
})

describe('Hermes stalled-turn recovery', () => {
  let adapter: HermesAcpAdapter
  let proc: ReturnType<typeof makeProc>
  let events: Array<Record<string, unknown>>
  let chunks: string[]
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    adapter = new HermesAcpAdapter()
    events = []
    chunks = []
  })
  afterEach(async () => {
    adapter.closeAll()
    await vi.advanceTimersByTimeAsync(500)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function update(update: Record<string, unknown>) {
    proc.stdout.emit('data', `${JSON.stringify({ method: 'session/update', params: { update } })}\n`)
  }
  async function start(signal?: AbortSignal, requestPermission?: () => Promise<boolean>) {
    const request = adapter.send(undefined, {
      messages: [{ role: 'user', content: 'hello' }], cwd: 'C:\\workspace', model: 'default', conversationId: 'stall', requestPermission,
    }, (chunk) => chunks.push(chunk), (event) => events.push(event), signal)
    const result = request.then((value) => ({ value }), (error: Error) => ({ error }))
    sendResponse(proc, 1, { protocolVersion: 1 })
    await vi.advanceTimersByTimeAsync(0)
    sendResponse(proc, 2, { sessionId: 'stall-session' })
    await vi.advanceTimersByTimeAsync(0)
    return { result }
  }

  it('warns then cancels a stalled model despite retry and usage traffic, preserving partial output', async () => {
    const { result } = await start()
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial' } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(events).toContainEqual({ type: 'activity', label: expect.stringContaining('no model progress') })
    update({ sessionUpdate: 'usage_update', inputTokens: 10, outputTokens: 2 })
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '⏳ Provider temporarily unavailable — retrying automatically in 60s (cycle 5/5); private details' } })
    proc.stderr.emit('data', Buffer.from('APITimeoutError secret=do-not-show\n'))
    await vi.advanceTimersByTimeAsync(180_000)
    expect(proc.stdin.write.mock.calls.some(([line]) => line.includes('session/cancel'))).toBe(true)
    // Late output and a cooperative success must not convert a timeout to success.
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Late' } })
    sendResponse(proc, 3, { stopReason: 'cancelled' })
    expect(await result).toMatchObject({ error: { name: 'HermesInactivityError' } })
    expect(chunks).toEqual(['Partial'])
    expect(events).toContainEqual({ type: 'text_end', blockId: expect.any(String) })
    expect(JSON.stringify(events)).not.toContain('do-not-show')
    expect(JSON.stringify(events)).not.toContain('private details')
    expect(proc.stdin.end).toHaveBeenCalled()
  })

  it('uses the saved timeout pair captured at turn start', async () => {
    const settings = vi.spyOn(hermesSettings, 'getHermesInactivitySettings').mockReturnValue({ warningSeconds: 1, cancelSeconds: 3 })
    const { result } = await start()
    settings.mockReturnValue({ warningSeconds: 120, cancelSeconds: 300 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toContainEqual({ type: 'activity', label: expect.stringContaining('no model progress') })
    await vi.advanceTimersByTimeAsync(3000)
    expect(await result).toMatchObject({ error: { name: 'HermesInactivityError', message: expect.stringContaining('3 seconds') } })
  })

  it('forces shutdown when Hermes ignores cancellation and can run a subsequent turn', async () => {
    const { result } = await start()
    await vi.advanceTimersByTimeAsync(301_000)
    expect(await result).toMatchObject({ error: { name: 'HermesInactivityError' } })
    await vi.advanceTimersByTimeAsync(500)
    expect(proc.kill).toHaveBeenCalled()
    proc = makeProc()
    mockSpawn.mockReturnValue(proc)
    const next = await start()
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered' } })
    sendResponse(proc, 3, {})
    expect(await next.result).toEqual({ value: 'Recovered' })
  })

  it('resets the model deadline on nonempty reasoning, but pending tools cannot suspend it', async () => {
    const { result } = await start()
    await vi.advanceTimersByTimeAsync(299_000)
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Working' } })
    expect(events).toContainEqual({ type: 'activity', label: 'Hermes progress resumed' })
    update({ sessionUpdate: 'tool_call', toolCallId: 'pending', status: 'pending' })
    await vi.advanceTimersByTimeAsync(299_000)
    expect(proc.stdin.end).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await result).toMatchObject({ error: { name: 'HermesInactivityError' } })
    expect(events).toContainEqual({ type: 'tool_end', id: 'pending', content: expect.any(String), isError: true })
  })

  it('suspends model waiting for concurrent tools and restarts it only after the final tool', async () => {
    const { result } = await start()
    update({ sessionUpdate: 'tool_call', toolCallId: 'a', status: 'pending' })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'in_progress' })
    update({ sessionUpdate: 'tool_call', toolCallId: 'b', status: 'in_progress' })
    await vi.advanceTimersByTimeAsync(300_000)
    expect(events.filter((event) => String(event.label).includes('tool has made no progress'))).toHaveLength(2)
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(proc.stdin.end).not.toHaveBeenCalled()
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed' })
    await vi.advanceTimersByTimeAsync(299_999)
    expect(proc.stdin.end).not.toHaveBeenCalled()
    sendResponse(proc, 3, {})
    expect(await result).toEqual({ value: '' })
    const count = events.length
    await vi.advanceTimersByTimeAsync(600_000)
    expect(events).toHaveLength(count)
  })

  it('suspends the model deadline while approval waits and denies a stale approval after Stop', async () => {
    let approve!: (value: boolean) => void
    const controller = new AbortController()
    const { result } = await start(controller.signal, () => new Promise((resolve) => { approve = resolve }))
    proc.stdout.emit('data', `${JSON.stringify({ id: 9, method: 'session/request_permission', params: {
      toolCall: { title: 'terminal' }, options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'deny', optionId: 'deny' }],
    } })}\n`)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(proc.stdin.end).not.toHaveBeenCalled()
    controller.abort()
    approve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(proc.stdin.write.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual(expect.objectContaining({ id: 9, result: { outcome: { outcome: 'selected', optionId: 'deny' } } }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(await result).toMatchObject({ error: expect.any(Error) })
  })

  it('cancels bootstrap promptly and rejects overlapping turns before a session exists', async () => {
    const controller = new AbortController()
    const req = { messages: [], cwd: 'C:\\workspace', model: 'default', conversationId: 'bootstrap' }
    const request = adapter.send(undefined, req, () => {}, undefined, controller.signal)
    const rejected = expect(request).rejects.toThrow()
    await expect(adapter.send(undefined, req, () => {})).rejects.toThrow('already processing')
    controller.abort()
    await rejected
    expect(proc.stdin.end).toHaveBeenCalled()
    expect(proc.stdin.write).toHaveBeenCalledTimes(1)
  })

  it('deduplicates fragmented retry diagnostics and clears them after model progress', async () => {
    const { result } = await start()
    proc.stderr.emit('data', Buffer.from('\u001b[31mAPITime'))
    proc.stderr.emit('data', Buffer.from('outError https://secret.example/key\u001b[0m\nAPITimeoutError\n'))
    expect(events.filter((event) => String(event.label).includes('connection failed'))).toHaveLength(1)
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Recovered' } })
    expect(events).toContainEqual({ type: 'activity', label: 'Hermes responding' })
    proc.stderr.emit('data', Buffer.from('APITimeoutError\n'))
    expect(events.filter((event) => String(event.label).includes('connection failed'))).toHaveLength(2)
    sendResponse(proc, 3, {})
    await result
    expect(JSON.stringify(events)).not.toContain('secret.example')
  })
})
