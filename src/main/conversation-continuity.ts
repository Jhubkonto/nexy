import { createHash } from 'crypto'
import type Database from 'better-sqlite3'
import { closeInterruptedExchange, parseContinuation, type ConversationContinuation } from '../shared/conversation-continuity'
import { isLegacyPortableOperationalSummary } from '../shared/conversation-portability'
import type { MessageContent, ProviderMessage } from './provider-core-types'
import type { CompressibleMessage } from './context-compression'

export type HistoryRow = {
  id: string; role: string; content: string; timestamp: number; is_edited?: number
  context_snapshot?: string | null; provider_history?: string | null; continuation_json?: string | null
}

export function writeContinuation(db: Database.Database, messageId: string | null, record: ConversationContinuation): void {
  if (!messageId) return
  db.prepare('UPDATE messages SET continuation_json = ? WHERE id = ?').run(JSON.stringify(record), messageId)
}

/** The unfinished exchange lives on the user row until the response is committed. A crash
 * therefore preserves completed actions without requiring an assistant display bubble. */
export function createTurnCapture(db: Database.Database, userId: string | null, submitted: MessageContent, backend: string) {
  let record: ConversationContinuation = { version: 1, backend, status: 'running', submitted, exchange: [] }
  const previous = userId ? db.prepare('SELECT continuation_json FROM messages WHERE id = ?').get(userId) as { continuation_json?: string } | undefined : undefined
  const previousDescriptions = parseContinuation(previous?.continuation_json)?.imageDescriptions
  if (previousDescriptions) record.imageDescriptions = previousDescriptions
  let finished = false
  const descriptions = new Map<string, string>()
  if (userId) {
    const rows = db.prepare('SELECT continuation_json FROM messages WHERE conversation_id = (SELECT conversation_id FROM messages WHERE id = ?)')
      .all(userId) as { continuation_json: string | null }[]
    for (const row of rows) for (const [key, value] of Object.entries(parseContinuation(row.continuation_json)?.imageDescriptions ?? {})) descriptions.set(key, value)
  }
  const imageKey = (url: string) => createHash('sha256').update(url).digest('hex')
  writeContinuation(db, userId, record)
  return {
    imageDescriptionCache: {
      get: (url: string) => descriptions.get(imageKey(url)),
      set(url: string, text: string) {
        const key = imageKey(url)
        descriptions.set(key, text)
        record = { ...record, imageDescriptions: { ...record.imageDescriptions, [key]: text } }
        writeContinuation(db, userId, record)
      },
    },
    checkpoint(messages: ProviderMessage[]) {
      record = { ...record, exchange: closeInterruptedExchange(messages) }
      writeContinuation(db, userId, record)
    },
    finish(assistantId: string, content: string, interrupted = false) {
      const exchange = record.exchange.length ? record.exchange : [{ role: 'assistant' as const, content }]
      // Atomic handoff prevents duplicate replay if the application exits while persisting.
      db.transaction(() => {
        writeContinuation(db, assistantId, { version: 1, backend, status: interrupted ? 'interrupted' : 'complete', exchange })
        writeContinuation(db, userId, { ...record, exchange: [], status: 'complete' })
      })()
      finished = true
    },
    interrupt() { if (!finished) { record = { ...record, status: 'interrupted' }; writeContinuation(db, userId, record) } },
  }
}

export function currentUserRow(db: Database.Database, conversationId: string, userId?: string | null): HistoryRow | undefined {
  return db.prepare(userId ? 'SELECT * FROM messages WHERE id = ? AND conversation_id = ?'
    : "SELECT * FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY timeline_order DESC, timestamp DESC, id DESC LIMIT 1")
    .get(...(userId ? [userId, conversationId] : [conversationId])) as HistoryRow | undefined
}

/** Select by the current user's ID, never by the number of display/tool rows. */
export function loadConversationHistory(db: Database.Database, conversationId: string, currentUserId: string, provider?: string): CompressibleMessage[] {
  const rows = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY timeline_order ASC, timestamp ASC, id ASC')
    .all(conversationId) as HistoryRow[]
  const currentIndex = rows.findIndex((row) => row.id === currentUserId)
  return historyFromRows(currentIndex < 0 ? rows : rows.slice(0, currentIndex), provider)
}

/** Only submitted user content and assistant-written answers cross user-turn boundaries.
 * Continuation/tool records remain durable timeline data, never later prompt input. */
export function historyFromRows(rows: HistoryRow[], _provider?: string): CompressibleMessage[] {
  return rows.flatMap((row): CompressibleMessage[] => {
    if (isLegacyPortableOperationalSummary(row.role, row.content) || !['user', 'assistant'].includes(row.role)) return []
    const record = parseContinuation(row.continuation_json)
    if (row.role === 'assistant' && isContextDiagnostic(row.content, row.context_snapshot)) return []
    const content = row.role === 'user' ? record?.submitted ?? row.content : row.content
    const text = typeof content === 'string' ? content : content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
    return [{ id: row.id, role: row.role, content: text, replay: [{ role: row.role as 'user' | 'assistant', content }], timestamp: row.timestamp }]
  })
}

export function isContextDiagnostic(content: string, snapshot?: string | null): boolean {
  try { if (snapshot && JSON.parse(snapshot).contextFailure) return true } catch { /* Legacy snapshots may be malformed. */ }
  return /^(?:This request is too large for |The request exceeds the model context budget|codex exited with code \d+:[\s\S]*input_too_large|Codex error:[\s\S]*input_too_large)/i.test(content.trim())
}

export function historyRevision(messages: CompressibleMessage[]): string {
  return createHash('sha256').update('text-only-history-v2\n').update(JSON.stringify(messages.map((m) => [m.id, m.replay ?? m.providerHistory ?? m.content]))).digest('hex')
}

export function collectHistoryImages(messages: ProviderMessage[]): { id: string; name: string; dataUrl: string }[] {
  const urls = new Set<string>()
  for (const message of messages) {
    if (Array.isArray(message.content)) for (const part of message.content) if (part.type === 'image_url') urls.add(part.image_url.url)
    if (message.role === 'tool') for (const image of message.images ?? []) urls.add(image.dataUrl)
  }
  return [...urls].map((dataUrl, index) => ({ id: `history-${index + 1}`, name: `History image ${index + 1}`, dataUrl }))
}
