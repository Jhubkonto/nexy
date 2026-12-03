import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ spawn: vi.fn(), kill: vi.fn() }))
vi.mock('child_process', async (original) => ({ ...await original<typeof import('child_process')>(), spawn: state.spawn }))
vi.mock('../cli-adapters/utils', async (original) => ({ ...await original<typeof import('../cli-adapters/utils')>(), killProcess: state.kill }))
import { AcpStdioConnection } from '../cli-adapters/acp-stdio'

function processFixture() {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false,
    stdin: { destroyed: false, writableEnded: false, write: vi.fn(), end: vi.fn() },
  })
}
describe('ACP stdio diagnostic and failure boundaries', () => {
  let proc: ReturnType<typeof processFixture>
  let connection: AcpStdioConnection
  const lines = vi.fn()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    proc = processFixture()
    state.spawn.mockReturnValue(proc)
    connection = new AcpStdioConnection('hermes', ['acp'], '.', () => {}, async () => ({}), undefined, lines)
  })
  afterEach(async () => { connection.close(); await vi.advanceTimersByTimeAsync(500); vi.useRealTimers() })

  it('decodes UTF-8 across chunks and flushes an unterminated final line', () => {
    const bytes = Buffer.from('⏳ retrying in 60s\nfinal')
    proc.stderr.emit('data', bytes.subarray(0, 1))
    proc.stderr.emit('data', bytes.subarray(1, 5))
    expect(lines).not.toHaveBeenCalled()
    proc.stderr.emit('data', bytes.subarray(5))
    proc.stderr.emit('end')
    expect(lines.mock.calls).toEqual([['⏳ retrying in 60s'], ['final']])
  })

  it('discards an oversized diagnostic until newline and bounds the retained tail', () => {
    proc.stderr.emit('data', Buffer.from('x'.repeat(8193)))
    proc.stderr.emit('data', Buffer.from('APITimeoutError\nConnectTimeout\n'))
    expect(lines.mock.calls).toEqual([['ConnectTimeout']])
    expect(connection.recentStderr().length).toBeLessThanOrEqual(8192)
    connection.close()
    proc.stderr.emit('data', Buffer.from('late\n'))
    expect(lines).toHaveBeenCalledTimes(1)
  })

  it('rejects pending requests and clears deadlines on exit without copying private stderr', async () => {
    const request = connection.request('session/new', {}, 300_000)
    const rejected = expect(request).rejects.toThrow('Hermes ACP exited (1)')
    proc.stderr.emit('data', Buffer.from('SECRET diagnostic\n'))
    proc.emit('close', 1, null)
    await rejected
    expect(state.kill).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports bootstrap timeouts safely and ignores a late RPC result', async () => {
    const request = connection.request('initialize', {}, 60_000)
    const rejected = expect(request).rejects.toThrow(/^Hermes ACP request timed out: initialize$/)
    proc.stderr.emit('data', Buffer.from('SECRET diagnostic\n'))
    await vi.advanceTimersByTimeAsync(60_000)
    await rejected
    proc.stdout.emit('data', '{"id":1,"result":{"protocolVersion":1}}\n')
    expect(vi.getTimerCount()).toBe(0)
  })
})
