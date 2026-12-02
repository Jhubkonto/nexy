import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  busy: true,
  desktopSend: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { setBadgeCount: vi.fn() },
  BrowserWindow: { getAllWindows: () => [{
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => true,
    webContents: { isDestroyed: () => false, send: state.desktopSend },
  }] },
  Notification: { isSupported: () => false },
  powerMonitor: { on: vi.fn() },
}))
vi.mock('../database', () => ({ getDatabase: () => state.db! }))
vi.mock('../safe-handle', () => ({ safeHandle: vi.fn() }))
vi.mock('../ws-server', () => ({ broadcastToMobile: vi.fn(), isMobileInForeground: () => true }))
vi.mock('../logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../fcm-sender', () => ({ sendDeferredJobNotification: vi.fn() }))
vi.mock('../chat-handlers', () => ({ dispatchChatSend: vi.fn().mockResolvedValue({ assistantMsgId: 'follow-up' }) }))
vi.mock('../active-chat-turns', () => ({ getActiveChatTurnSnapshot: () => state.busy ? { status: 'active' } : null }))

import { initializeBaseSchema, runMigrations } from '../database-migrations'
import { startDeferMcpBridge, type DeferMcpBridge } from '../defer-mcp-bridge'
import { drainReadyDeferredCallbacks, getDeferredCallback, listPendingDeferredCallbacks } from '../deferred-callbacks'
import { endActivity, getActivitySnapshot, startActivity } from '../activity-tracker'
import { resetActivityBadgeForTests } from '../activity-badge'
import { dispatchChatSend } from '../chat-handlers'
import { broadcastToMobile } from '../ws-server'

let bridge: DeferMcpBridge | undefined

beforeEach(() => {
  vi.clearAllMocks()
  resetActivityBadgeForTests()
  state.busy = true
  state.db = new Database(':memory:')
  initializeBaseSchema(state.db)
  runMigrations(state.db)
  state.db.prepare('INSERT INTO conversations (id, title) VALUES (?, ?)').run('conversation', 'Background test')
})

afterEach(() => {
  bridge?.close()
  bridge = undefined
  getActivitySnapshot().forEach((activity) => endActivity(activity.id, { completed: false }))
  state.db?.close()
  state.db = null
})

describe('tracked command lifecycle across reply completion', () => {
  it.each(['success', 'failure', 'timeout'] as const)('keeps activity until %s and delivers one queued follow-up', async (outcome) => {
    startActivity({ id: 'chat:conversation', kind: 'chat', conversationId: 'conversation', label: 'Responding' })
    bridge = await startDeferMcpBridge({ conversationId: 'conversation', cwd: process.cwd() })
    const command = outcome === 'timeout'
      ? process.platform === 'win32' ? 'set /p NEXY_TEST_WAIT=' : 'exec sleep 30'
      : `"${process.execPath}" -e "setTimeout(()=>{console.log('job output');process.exit(${outcome === 'success' ? 0 : 3})},1000)"`
    const response = await fetch(`http://127.0.0.1:${bridge.server.env.NEXY_DEFER_BRIDGE_PORT}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Secret': bridge.server.env.NEXY_DEFER_BRIDGE_SECRET },
      body: JSON.stringify({ toolName: 'run_and_notify', args: {
        command, label: 'Delayed command', ...(outcome === 'timeout' ? { timeoutMs: 200 } : {}),
      } }),
    })
    expect(await response.json()).toMatchObject({ success: true })
    const [callback] = listPendingDeferredCallbacks()
    expect(callback).toBeTruthy()

    // The adapter closes its bridge and chat activity when the reply ends.
    bridge.close()
    bridge = undefined
    endActivity('chat:conversation')
    const expectedActivity = expect.objectContaining({
      id: `deferred:${callback.id}`, conversationId: 'conversation', label: 'Background task running',
    })
    expect(getActivitySnapshot()).toEqual([expectedActivity])
    expect(state.desktopSend).toHaveBeenLastCalledWith('activity:changed', [expectedActivity])
    expect(broadcastToMobile).toHaveBeenLastCalledWith({ event: 'activity:changed', data: { activities: [expectedActivity] } })
    expect(dispatchChatSend).not.toHaveBeenCalled()

    // A user turn can still be active when the command completes.
    await vi.waitFor(() => expect(getDeferredCallback(callback.id)?.status).not.toBe('pending'), { timeout: 8000 })
    expect(getDeferredCallback(callback.id)).toMatchObject({ status: 'ready', result: { status: outcome } })
    expect(getActivitySnapshot()).toEqual([])
    expect(state.desktopSend).toHaveBeenLastCalledWith('activity:changed', [])
    expect(broadcastToMobile).toHaveBeenLastCalledWith({ event: 'activity:changed', data: { activities: [] } })
    expect(await drainReadyDeferredCallbacks()).toBe(0)
    expect(dispatchChatSend).not.toHaveBeenCalled()

    state.busy = false
    expect(await drainReadyDeferredCallbacks()).toBe(1)
    expect(await drainReadyDeferredCallbacks()).toBe(0)
    expect(dispatchChatSend).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dispatchChatSend).mock.calls[0][2]).toContain(`Outcome: ${outcome}`)
    expect(getDeferredCallback(callback.id)?.status).toBe('fired')
  })
})
