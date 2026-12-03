import type { ActiveChatTurnSnapshot, ActiveChatTurnToolCallSnapshot, ChatTurnEvent } from '../shared/chat-turn-types'
import { ChatAnimationDiagnostics } from '../shared/chat-animation-diagnostics'
import { writeFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync } from 'fs'
import { randomUUID } from 'crypto'
import { tmpdir } from 'os'
import { join } from 'path'

const TERMINAL_TTL_MS = 30_000
export const ACTIVE_REPLAY_MEMORY_BYTES = 1_048_576
const ACTIVE_REPLAY_MEMORY_EVENTS = 2048
let replayDirectory: string | null = null

/** Use a profile-owned cache. Replays from a previous process are not resumable. */
export function initializeActiveChatReplay(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(directory)) {
    if (/^nexy-replay-[a-f0-9-]+\.jsonl$/.test(name)) {
      try { unlinkSync(join(directory, name)) } catch (error) { console.error('[chat] Could not remove stale replay:', error) }
    }
  }
  replayDirectory = directory
}

interface StoredTurn extends ActiveChatTurnSnapshot {
  terminalAt?: number
  replayPaths?: string[]
  bufferedBytes: number
}

const turns = new Map<string, StoredTurn>()
export const activeChatTurnDiagnostics = new ChatAnimationDiagnostics()

export function recordActiveChatTurnEvent(event: ChatTurnEvent): void {
  pruneActiveChatTurns()
  if (event.type === 'turn_started') {
    clearActiveChatTurn(event.conversationId)
    turns.set(event.conversationId, {
      conversationId: event.conversationId,
      turnId: event.turnId,
      latestSequence: event.sequence,
      assistantText: '',
      status: 'active',
      toolCalls: [],
      activity: null,
      events: [event],
      bufferedBytes: Buffer.byteLength(JSON.stringify(event)) + 1,
    })
    return
  }
  const current = turns.get(event.conversationId)
  if (!current || current.turnId !== event.turnId) return
  activeChatTurnDiagnostics.recordSequence(current.latestSequence, event.sequence)
  if (event.sequence <= current.latestSequence) return
  current.latestSequence = event.sequence
  current.events.push(event)
  current.bufferedBytes += Buffer.byteLength(JSON.stringify(event)) + 1
  updateProjection(current, event, !current.replayPaths?.length)
  if (current.bufferedBytes >= ACTIVE_REPLAY_MEMORY_BYTES || current.events.length >= ACTIVE_REPLAY_MEMORY_EVENTS) {
    try {
      replayDirectory ??= mkdtempSync(join(tmpdir(), 'nexy-replay-'))
      const replayPath = join(replayDirectory, `nexy-replay-${randomUUID()}.jsonl`)
      try {
        writeFileSync(replayPath, current.events.map((item) => JSON.stringify(item)).join('\n') + '\n', { mode: 0o600, flag: 'wx' })
      } catch (error) {
        try { unlinkSync(replayPath) } catch { /* May not have been created. */ }
        throw error
      }
      current.replayPaths ??= []
      current.replayPaths.push(replayPath)
      current.events = []
      current.bufferedBytes = 0
      current.assistantText = ''
      current.toolCalls = []
    } catch (error) {
      // Preserve replay correctness if the cache cannot be written.
      console.error('[chat] Could not spill active replay:', error)
    }
  }
}

function updateProjection(current: StoredTurn, event: ChatTurnEvent, includeContent = true): void {
  if (includeContent && event.type === 'assistant_text_delta') current.assistantText += event.chunk
  if (event.type === 'tool_started') {
    if (includeContent) {
      upsertToolCall(current.toolCalls, {
        id: event.id,
        toolName: event.name,
        serverName: event.serverName,
        args: event.input,
        result: '',
        success: true,
        inProgress: true,
      })
    }
    current.activity = { state: 'tool', label: `Running ${event.name}`, toolName: event.name, serverName: event.serverName }
  }
  if (includeContent && event.type === 'tool_finished') {
    upsertToolCall(current.toolCalls, {
      id: event.id,
      toolName: event.toolName,
      serverName: event.serverName,
      args: event.args,
      result: event.result,
      success: event.success,
      inProgress: false,
    })
  }
  if (event.type === 'activity_changed') {
    current.activity = { state: event.state, label: event.label, toolName: event.toolName, serverName: event.serverName }
  }
  if (event.type === 'turn_completed' || event.type === 'turn_failed') {
    current.status = event.type === 'turn_completed' ? 'completed' : 'failed'
    current.terminalAt = Date.now()
  }
}

function upsertToolCall(toolCalls: ActiveChatTurnToolCallSnapshot[], next: ActiveChatTurnToolCallSnapshot): void {
  const index = next.id ? toolCalls.findIndex((tc) => tc.id === next.id) : -1
  if (index === -1) {
    toolCalls.push(next)
  } else {
    toolCalls[index] = next
  }
}

export function getActiveChatTurnSnapshot(conversationId: string): ActiveChatTurnSnapshot | null {
  pruneActiveChatTurns()
  const turn = turns.get(conversationId)
  if (!turn) return null
  if (turn.replayPaths?.length) {
    const events = [
      ...turn.replayPaths.flatMap((file) => readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as ChatTurnEvent)),
      ...structuredClone(turn.events),
    ]
    const projection: StoredTurn = { ...turn, events, assistantText: '', toolCalls: [] }
    for (const event of events) updateProjection(projection, event)
    // Disk events and the projection already belong to this request. Clone only the
    // bounded tail instead of duplicating the complete replay a second time.
    return { conversationId, turnId: turn.turnId, latestSequence: turn.latestSequence,
      assistantText: projection.assistantText, status: turn.status, toolCalls: projection.toolCalls, activity: projection.activity, events }
  }
  return turn ? structuredClone({
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    latestSequence: turn.latestSequence,
    assistantText: turn.assistantText,
    status: turn.status,
    toolCalls: turn.toolCalls,
    activity: turn.activity,
    events: turn.events,
  }) : null
}

export function clearActiveChatTurn(conversationId: string, turnId?: string): void {
  const current = turns.get(conversationId)
  if (current && (!turnId || current.turnId === turnId)) {
    for (const file of current.replayPaths ?? []) {
      try { unlinkSync(file) } catch { /* Startup also removes stale replay files. */ }
    }
    turns.delete(conversationId)
  }
}

export function clearAllActiveChatTurns(): void {
  for (const id of turns.keys()) clearActiveChatTurn(id)
}

export function pruneActiveChatTurns(now = Date.now()): void {
  for (const [conversationId, turn] of turns) {
    if (turn.terminalAt && now - turn.terminalAt >= TERMINAL_TTL_MS) clearActiveChatTurn(conversationId)
  }
}

export function resetActiveChatTurnsForTest(): void {
  clearAllActiveChatTurns()
  activeChatTurnDiagnostics.reset()
}
