import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeBaseSchema, runMigrations } from '../database-migrations'

const { state, ipcHandlers, mockIpcMain } = vi.hoisted(() => {
  const state: { db: Database.Database | null } = { db: null }
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  const mockIpcMain = {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    }),
    removeHandler: vi.fn(),
  }

  return { state, ipcHandlers, mockIpcMain }
})

vi.mock('electron', () => ({ ipcMain: mockIpcMain }))
vi.mock('../database', () => ({ getDatabase: () => state.db }))
vi.mock('../safe-handle', () => ({
  safeHandle: (channel: string, handler: (...args: unknown[]) => unknown) => {
    ipcHandlers.set(channel, handler)
  },
}))
vi.mock('../cli-adapters/claude', () => ({
  ClaudeAdapter: { isAvailable: vi.fn(() => false) },
}))
vi.mock('../cli-adapters/codex', () => ({
  CodexAdapter: { isAvailable: vi.fn(() => false) },
}))
vi.mock('../cli-adapters/hermes', () => ({
  HermesAdapter: { isAvailable: vi.fn(() => false) },
}))

import { registerAuthHandlers, retrieveAuthMode, storeAuthMode } from '../auth'

describe('auth', () => {
  beforeEach(() => {
    state.db = new Database(':memory:')
    initializeBaseSchema(state.db)
    runMigrations(state.db)
    ipcHandlers.clear()
    vi.clearAllMocks()
  })

  afterEach(() => { state.db?.close(); state.db = null })

  it('stores and retrieves BYOK auth mode', () => {
    storeAuthMode('byok')
    expect(retrieveAuthMode()).toBe('byok')
  })

  it('defaults to none when auth mode is missing', () => {
    expect(retrieveAuthMode()).toBe('none')
  })

  it('registers BYOK auth handlers', () => {
    registerAuthHandlers()
    expect(ipcHandlers.has('auth:status')).toBe(true)
    expect(ipcHandlers.has('auth:login-byok')).toBe(true)
    expect(ipcHandlers.has('auth:logout')).toBe(true)
  })

  it('auth:status returns BYOK state', async () => {
    storeAuthMode('byok')
    registerAuthHandlers()

    const handler = ipcHandlers.get('auth:status') as () => { authenticated: boolean; mode: string; user: null; cliInstalled: boolean; clis: { claude: boolean; codex: boolean } }
    expect(handler()).toEqual({
      authenticated: true,
      mode: 'byok',
      user: null,
      cliInstalled: false,
      clis: { claude: false, codex: false, hermes: false },
    })
  })

  it('auth:login-byok enables BYOK mode', async () => {
    registerAuthHandlers()

    const handler = ipcHandlers.get('auth:login-byok') as () => { success: boolean }
    expect(handler()).toEqual({ success: true })
    expect(retrieveAuthMode()).toBe('byok')
  })

  it('auth:logout clears legacy auth rows and resets mode', async () => {
    for (const [key, value] of [['auth_mode', 'byok'], ['auth_token', 'token'], ['auth_encrypted', 'true'], ['auth_user', '{"login":"octocat"}']]) {
      state.db!.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
    }
    registerAuthHandlers()

    const handler = ipcHandlers.get('auth:logout') as () => boolean
    expect(handler()).toBe(true)
    expect(retrieveAuthMode()).toBe('none')
    expect(state.db!.prepare("SELECT key FROM settings WHERE key IN ('auth_token', 'auth_encrypted', 'auth_user')").all()).toEqual([])
  })
})
