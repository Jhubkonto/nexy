import { BrowserWindow } from 'electron'
import { broadcastToMobile } from './ws-server'

export function broadcastConversationRenamed(id: string, title: string, updatedAt = Date.now()): void {
  const data = { id, title, updatedAt }
  broadcastToMobile({ event: 'conversation:renamed', data })
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send('conversation:renamed', data)
  })
}

/** Notify both transports so controls update even when the chat is idle. */
export function broadcastConversationModeUpdated(conversationId: string, mode: import('./conversation-mode').ConversationModeState): void {
  broadcastToMobile({ event: 'conversation:mode-updated', data: { conversationId, ...mode } })
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send('conversation:mode-updated', { conversationId })
  })
}
