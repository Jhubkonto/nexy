import { ipcMain } from 'electron'
import type { IpcChannels } from '../shared/types'
import { debugLog } from './debug-mode'

const trustedRenderers = new WeakMap<Electron.WebContents, string>()

/** Register only application-owned windows, using the exact URL they load. */
export function trustRenderer(sender: Electron.WebContents, url: string): void {
  const expected = new URL(url)
  expected.hash = ''
  trustedRenderers.set(sender, expected.href)
}

/** Only the registered renderer's main frame may invoke privileged handlers. */
export function validateSender(event: Electron.IpcMainInvokeEvent): boolean {
  const expected = trustedRenderers.get(event.sender)
  if (!expected || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false
  try {
    const actual = new URL(event.senderFrame.url)
    actual.hash = ''
    return actual.href === expected
  } catch {
    return false
  }
}

/**
 * Wraps an IPC handler with try/catch to prevent unhandled rejections.
 * Returns `{ error: string }` on failure instead of crashing.
 * Rejects invocations from untrusted senders (defence-in-depth).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function safeHandle(channel: IpcChannels, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!validateSender(event)) {
      debugLog('ipc', `rejected [${channel}]: unauthorized sender`)
      console.warn(`[ipc] rejected [${channel}]: unauthorized sender`)
      return { error: 'Unauthorized sender' }
    }
    try {
      return await handler(event, ...args)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      debugLog('ipc', `error [${channel}]: ${msg}`)
      console.error(`[ipc] error [${channel}]:`, err)
      return { error: err instanceof Error ? err.message : 'Unknown error' }
    }
  })
}
