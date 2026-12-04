import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  activeChatTurnDiagnostics,
  clearActiveChatTurn,
  getActiveChatTurnSnapshot,
  initializeActiveChatReplay,
  pruneActiveChatTurns,
  recordActiveChatTurnEvent,
  resetActiveChatTurnsForTest,
} from '../active-chat-turns'
import type { ChatTurnEvent } from '../../shared/chat-turn-types'

// Independent contract: at most 1 MiB of an active turn's replay stays in memory.
const REPLAY_MEMORY_BUDGET = 1_048_576

function event(type: ChatTurnEvent['type'], sequence: number, extra: Record<string, unknown> = {}): ChatTurnEvent {
  return {
    type,
    conversationId: 'conv-1',
    turnId: 'turn-1',
    sequence,
    timestamp: sequence,
    ...extra,
  } as ChatTurnEvent
}

describe('active chat turns', () => {
  let directory: string
  beforeEach(resetActiveChatTurnsForTest)
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'nexy-replay-test-'))
    initializeActiveChatReplay(directory)
  })
  afterEach(() => { resetActiveChatTurnsForTest(); rmSync(directory, { recursive: true, force: true }) })

  it('retains the complete replay if spilling fails', () => {
    rmSync(directory, { recursive: true, force: true })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      recordActiveChatTurnEvent(event('turn_started', 1))
      const payload = event('tool_finished', 2, { toolName: 'Search', result: 'x'.repeat(REPLAY_MEMORY_BUDGET), success: true })
      recordActiveChatTurnEvent(payload)
      expect(getActiveChatTurnSnapshot('conv-1')?.events[1]).toEqual(payload)
      expect(error).toHaveBeenCalledOnce()
    } finally { error.mockRestore() }
  })

  it('spills long tool-heavy turns without losing chronology or snapshot projections', () => {
    const expected = [event('turn_started', 1)]
    for (let index = 0; index < 300; index++) {
      expected.push(event('assistant_text_delta', index * 3 + 2, { chunk: `answer ${index}`, blockId: `text-${index}` }))
      expected.push(event('tool_started', index * 3 + 3, { id: `tool-${index}`, name: 'Search', input: { index } }))
      expected.push(event('tool_finished', index * 3 + 4, { id: `tool-${index}`, toolName: 'Search', result: `${index}:` + 'x'.repeat(32768), success: true }))
    }
    expected.forEach(recordActiveChatTurnEvent)
    const replayFiles = readdirSync(directory)
    const spilledBytes = replayFiles.reduce((sum, file) => sum + statSync(join(directory, file)).size, 0)
    expect(spilledBytes).toBeGreaterThan(REPLAY_MEMORY_BUDGET * 8)
    const snapshot = getActiveChatTurnSnapshot('conv-1')!
    expect(snapshot.events).toEqual(expected)
    expect(snapshot.toolCalls).toHaveLength(300)
    expect(snapshot.assistantText).toBe(expected.filter((item) => item.type === 'assistant_text_delta').map((item) => item.chunk).join(''))
    const lastTimestamp = snapshot.events.at(-1)!.timestamp
    const firstResult = snapshot.toolCalls[0].result
    snapshot.events.at(-1)!.timestamp = -1
    snapshot.toolCalls[0].result = 'consumer mutation'
    const restored = getActiveChatTurnSnapshot('conv-1')!
    expect(restored.events.at(-1)!.timestamp).toBe(lastTimestamp)
    expect(restored.toolCalls[0].result).toBe(firstResult)
    clearActiveChatTurn('conv-1')
    expect(readdirSync(directory)).toEqual([])
  })

  it('builds an ordered authoritative snapshot and drops duplicates', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('assistant_text_delta', 2, { chunk: 'hello' }))
    recordActiveChatTurnEvent(event('assistant_text_delta', 2, { chunk: 'duplicate' }))
    recordActiveChatTurnEvent(event('assistant_text_delta', 3, { chunk: ' world' }))
    expect(getActiveChatTurnSnapshot('conv-1')).toMatchObject({
      turnId: 'turn-1',
      latestSequence: 3,
      assistantText: 'hello world',
      status: 'active',
      events: [
        expect.objectContaining({ type: 'turn_started', sequence: 1 }),
        expect.objectContaining({ type: 'assistant_text_delta', sequence: 2, chunk: 'hello' }),
        expect.objectContaining({ type: 'assistant_text_delta', sequence: 3, chunk: ' world' }),
      ],
    })
  })

  it('preserves exact interleaved replay chronology for re-entry', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('assistant_text_delta', 2, { blockId: 'lead', chunk: 'Before' }))
    recordActiveChatTurnEvent(event('text_segment_done', 3, { blockId: 'lead' }))
    recordActiveChatTurnEvent(event('thinking_delta', 4, { blockId: 'reason', chunk: 'Check' }))
    recordActiveChatTurnEvent(event('thinking_done', 5, { blockId: 'reason' }))
    recordActiveChatTurnEvent(event('tool_started', 6, { id: 'tool-1', name: 'Search' }))
    recordActiveChatTurnEvent(event('tool_finished', 7, { id: 'tool-1', toolName: 'Search', result: 'ok', success: true }))
    recordActiveChatTurnEvent(event('assistant_text_delta', 8, { blockId: 'tail', chunk: 'After' }))

    expect(getActiveChatTurnSnapshot('conv-1')?.events.map((item) => [item.sequence, item.type])).toEqual([
      [1, 'turn_started'],
      [2, 'assistant_text_delta'],
      [3, 'text_segment_done'],
      [4, 'thinking_delta'],
      [5, 'thinking_done'],
      [6, 'tool_started'],
      [7, 'tool_finished'],
      [8, 'assistant_text_delta'],
    ])
  })

  it('marks terminal snapshots for reconnect recovery', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('turn_completed', 2))
    expect(getActiveChatTurnSnapshot('conv-1')?.status).toBe('completed')
  })

  it('records sequence gaps while preserving ordered replay', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('assistant_text_delta', 3, { chunk: 'after gap' }))
    expect(activeChatTurnDiagnostics.read().sequenceGaps).toBe(1)
    expect(getActiveChatTurnSnapshot('conv-1')?.assistantText).toBe('after gap')
  })

  it('serves immutable snapshots to simultaneous consumers', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('assistant_text_delta', 2, { chunk: 'shared' }))
    const desktop = getActiveChatTurnSnapshot('conv-1')
    const android = getActiveChatTurnSnapshot('conv-1')
    expect(desktop).toEqual(android)
    if (desktop) {
      desktop.assistantText = 'mutated consumer copy'
      desktop.events[1] = event('assistant_text_delta', 2, { chunk: 'mutated event' })
    }
    expect(getActiveChatTurnSnapshot('conv-1')?.assistantText).toBe('shared')
    expect(getActiveChatTurnSnapshot('conv-1')?.events[1]).toMatchObject({ chunk: 'shared' })
  })

  it('tracks tool calls (upserted by id) and the latest activity so a re-fetching client can restore what already ran', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('tool_started', 2, { id: 'call-1', name: 'WebSearch', input: { query: 'a' } }))
    recordActiveChatTurnEvent(event('tool_finished', 3, {
      id: 'call-1', toolName: 'WebSearch', args: { query: 'a' }, result: 'results', success: true,
    }))
    recordActiveChatTurnEvent(event('tool_started', 4, { id: 'call-2', name: 'WebSearch', input: { query: 'b' } }))

    const snapshot = getActiveChatTurnSnapshot('conv-1')
    expect(snapshot?.toolCalls).toEqual([
      { id: 'call-1', toolName: 'WebSearch', serverName: undefined, args: { query: 'a' }, result: 'results', success: true, inProgress: false },
      { id: 'call-2', toolName: 'WebSearch', serverName: undefined, args: { query: 'b' }, result: '', success: true, inProgress: true },
    ])
    expect(snapshot?.activity).toEqual({ state: 'tool', label: 'Running WebSearch', toolName: 'WebSearch', serverName: undefined })
  })

  it('cleans persisted and expired terminal turns', () => {
    recordActiveChatTurnEvent(event('turn_started', 1))
    clearActiveChatTurn('conv-1', 'other-turn')
    expect(getActiveChatTurnSnapshot('conv-1')).not.toBeNull()
    clearActiveChatTurn('conv-1', 'turn-1')
    expect(getActiveChatTurnSnapshot('conv-1')).toBeNull()

    recordActiveChatTurnEvent(event('turn_started', 1))
    recordActiveChatTurnEvent(event('turn_completed', 2))
    pruneActiveChatTurns(Date.now() + 30_001)
    expect(getActiveChatTurnSnapshot('conv-1')).toBeNull()
  })
})
