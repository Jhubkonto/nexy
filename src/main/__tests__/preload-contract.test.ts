import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ invoke: vi.fn(), expose: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: state.expose },
  ipcRenderer: { invoke: state.invoke, on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}))

describe('preload invocation contract', () => {
  let api: { getSettings: () => Promise<unknown> }
  beforeEach(async () => {
    vi.resetModules()
    state.invoke.mockReset()
    state.expose.mockReset()
    await import('../../preload/index')
    api = state.expose.mock.calls[0][1]
  })
  it('rejects the structured transport error returned by safeHandle', async () => {
    state.invoke.mockResolvedValue({ error: 'Unauthorized sender' })
    await expect(api.getSettings()).rejects.toThrow('Unauthorized sender')
  })
  it('preserves successful results and domain records containing an error field', async () => {
    const record = { theme: 'dark', error: 'previous diagnostic' }
    state.invoke.mockResolvedValue(record)
    await expect(api.getSettings()).resolves.toEqual(record)
  })
})
