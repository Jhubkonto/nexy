import { describe, expect, it } from 'vitest'
import type { ChatTurnEvent } from '../../shared/chat-turn-types'
import { chatTurnReducer, createEmptyChatTurnState } from '../hooks/chat-turn-reducer'

function event(overrides: Partial<ChatTurnEvent> & { type: ChatTurnEvent['type']; sequence: number }): ChatTurnEvent {
  return {
    conversationId: 'conv-1',
    turnId: 'turn-1',
    timestamp: 1000 + overrides.sequence,
    ...overrides,
  } as ChatTurnEvent
}

describe('chatTurnReducer', () => {
  it('distinguishes replayed starts, newer authoritative starts and foreign turns', () => {
    const start = event({ type: 'turn_started', sequence: 1 })
    const state = chatTurnReducer(createEmptyChatTurnState('conv-1'), start)
    expect(chatTurnReducer(state, start)).toBe(state)
    expect(chatTurnReducer(state, event({ type: 'assistant_text_delta', turnId: 'foreign', sequence: 2, chunk: 'wrong turn' }))).toBe(state)
    const newer = chatTurnReducer(state, event({ type: 'turn_started', sequence: 2 }))
    expect(newer).not.toBe(state)
    expect(newer.lastSequence).toBe(2)
    expect(newer.status).toBe('active')
  })

  it('accumulates and completes segmented text without changing earlier state', () => {
    const initial = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'turn_started', sequence: 1 }))
    const first = chatTurnReducer(initial, event({ type: 'assistant_text_delta', sequence: 2, chunk: 'Hello', blockId: 'text-a' }))
    expect(first.textBlocks.get('text-a')).toEqual({ blockId: 'text-a', content: 'Hello', done: false, firstSeenSequence: 2 })
    const second = chatTurnReducer(first, event({ type: 'assistant_text_delta', sequence: 3, chunk: ' world', blockId: 'text-a' }))
    expect(second.textBlocks.get('text-a')).toEqual({ blockId: 'text-a', content: 'Hello world', done: false, firstSeenSequence: 2 })
    expect(first.text).toBe('Hello')
    expect(first.textBlocks.get('text-a')?.content).toBe('Hello')
    expect(second.text).toBe('Hello world')
    expect(second.status).toBe('streaming')
    const done = chatTurnReducer(second, event({ type: 'text_segment_done', sequence: 4, blockId: 'text-a' }))
    expect(done.textBlocks.get('text-a')).toEqual({ blockId: 'text-a', content: 'Hello world', done: true, firstSeenSequence: 2 })
    const missing = chatTurnReducer(done, event({ type: 'text_segment_done', sequence: 5, blockId: 'missing' }))
    expect(missing.textBlocks).toBe(done.textBlocks)
    expect(missing.lastSequence).toBe(5)
  })

  it('closes text segments on either terminal event', () => {
    for (const type of ['turn_completed', 'turn_failed'] as const) {
      let state = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'turn_started', sequence: 1 }))
      state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 2, blockId: 'a', chunk: 'partial' }))
      state = chatTurnReducer(state, event({ type, sequence: 3, errorType: 'api', message: 'failed', retryable: false }))
      expect(state.textBlocks.get('a')).toEqual({ blockId: 'a', content: 'partial', done: true, firstSeenSequence: 2 })
    }
  })

  it('commits user messages and advances history snapshots without replacing output', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'user_message_committed', sequence: 1, messageId: 'm' }))
    expect(state).toMatchObject({ status: 'active', conversationId: 'conv-1', turnId: 'turn-1', lastSequence: 1 })
    const snapshot = chatTurnReducer(state, event({ type: 'history_snapshot_received', sequence: 2, messageCount: 7 }))
    expect(snapshot).toEqual({ ...state, lastSequence: 2 })
  })

  it('keeps unsegmented text out of the segmented timeline', () => {
    const state = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'assistant_text_delta', sequence: 1, chunk: 'legacy output' }))
    expect(state.text).toBe('legacy output')
    expect(state.textBlocks.size).toBe(0)
  })

  it('retains distinct tool results when the provider supplies no call IDs', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'tool_finished', sequence: 1, toolName: 'first', result: 'one', success: true }))
    state = chatTurnReducer(state, event({ type: 'tool_finished', sequence: 2, toolName: 'second', result: 'two', success: false }))
    expect(state.toolCalls.map(({ toolName, result, success }) => ({ toolName, result, success }))).toEqual([
      { toolName: 'first', result: 'one', success: true }, { toolName: 'second', result: 'two', success: false },
    ])
  })

  it('keeps question requests, activity, resolution and cancellation independently', () => {
    let state = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'turn_started', sequence: 1 }))
    const request = { requestId: 'question', conversationId: 'conv-1', turnId: 'turn-1', source: 'byok' as const, questions: [] }
    state = chatTurnReducer(state, event({ type: 'user_input_requested', sequence: 2, request }))
    expect(state.status).toBe('active')
    expect(state.activity).toEqual({ state: 'approval', label: 'Waiting for your answer' })
    expect(state.userInputs.get('question')).toEqual({ request, status: 'pending', firstSeenSequence: 2 })
    const answers = [{ questionId: 'q', selectedOptionIds: ['yes'] }]
    state = chatTurnReducer(state, event({ type: 'user_input_resolved', sequence: 3, requestId: 'question', answers }))
    expect(state.activity).toEqual({ state: 'thinking', label: 'Processing your answer' })
    expect(state.userInputs.get('question')).toEqual({ request, status: 'resolved', answers, firstSeenSequence: 2 })
    state = chatTurnReducer(state, event({ type: 'user_input_cancelled', sequence: 4, requestId: 'question', reason: 'turn stopped' }))
    expect(state.userInputs.get('question')).toEqual({ request, status: 'cancelled', answers, reason: 'turn stopped', firstSeenSequence: 2 })
    for (const type of ['user_input_resolved', 'user_input_cancelled'] as const) {
      const missing = chatTurnReducer(state, event({ type, sequence: 5, requestId: 'missing', answers: [], reason: 'unknown' }))
      expect(missing.userInputs).toBe(state.userInputs)
      expect(missing.lastSequence).toBe(5)
    }
  })

  it('updates the correct tool without dropping other calls or changing first-seen order', () => {
    let state = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'turn_started', sequence: 1 }))
    for (const [sequence, id] of [[2, 'first'], [3, 'second']] as const) {
      state = chatTurnReducer(state, event({ type: 'tool_started', sequence, id, name: id, serverName: 'server' }))
      expect(state.status).toBe('active')
      expect(state.activity).toEqual({ state: 'tool', label: `Running ${id}`, toolName: id, serverName: 'server' })
    }
    state = chatTurnReducer(state, event({ type: 'tool_finished', sequence: 4, id: 'second', toolName: 'second', result: 'done', success: true }))
    expect(state.status).toBe('active')
    expect(state.toolCalls.map(({ id, result, firstSeenSequence, inProgress }) => ({ id, result, firstSeenSequence, inProgress }))).toEqual([
      { id: 'first', result: '', firstSeenSequence: 2, inProgress: true },
      { id: 'second', result: 'done', firstSeenSequence: 3, inProgress: false },
    ])
  })
  it('ignores duplicate text and thinking sequence numbers', () => {
    let state = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'turn_started', sequence: 1 }))
    const text = event({ type: 'assistant_text_delta', sequence: 2, chunk: 'Hello', blockId: 'text' })
    state = chatTurnReducer(state, text)
    expect(chatTurnReducer(state, text)).toBe(state)
    expect(state.text).toBe('Hello')
    expect(state.textBlocks.get('text')?.content).toBe('Hello')
    const thinking = event({ type: 'thinking_delta', sequence: 3, blockId: 'reason', chunk: 'Think' })
    state = chatTurnReducer(state, thinking)
    expect(chatTurnReducer(state, thinking)).toBe(state)
    expect(state.thinkingBlocks.get('reason')?.content).toBe('Think')
  })

  it('does not reset output when turn_started is replayed', () => {
    const started = event({ type: 'turn_started', sequence: 1 })
    let state = chatTurnReducer(createEmptyChatTurnState('conv-1'), started)
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 2, chunk: 'Hello' }))
    expect(chatTurnReducer(state, started)).toBe(state)
  })

  it.each(['turn_completed', 'turn_failed'] as const)('preserves terminal state after %s and permits a new turn', (type) => {
    let state = chatTurnReducer(createEmptyChatTurnState('conv-1'), event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 2, chunk: 'Saved' }))
    const terminal = event({ type, sequence: 3, errorType: 'api', message: 'Failed', retryable: true })
    state = chatTurnReducer(state, terminal)
    expect(chatTurnReducer(state, terminal)).toBe(state)
    expect(chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 4, chunk: 'late' }))).toBe(state)
    const next = chatTurnReducer(state, event({ type: 'turn_started', turnId: 'turn-2', sequence: 1 }))
    expect(next.status).toBe('active')
    expect(next.turnId).toBe('turn-2')
    expect(next.text).toBe('')
  })
  it('keeps a structured question in sequence through resolution', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({
      type: 'user_input_requested', sequence: 2,
      request: {
        requestId: 'request-1', conversationId: 'conv-1', turnId: 'turn-1', source: 'byok',
        questions: [{ id: 'q', prompt: 'Choose', selection: 'single', allowFreeText: true }],
      },
    }))
    expect(state.userInputs.get('request-1')?.status).toBe('pending')
    state = chatTurnReducer(state, event({
      type: 'user_input_resolved', sequence: 3, requestId: 'request-1',
      answers: [{ questionId: 'q', selectedOptionIds: [], text: 'Custom' }],
    }))
    expect(state.userInputs.get('request-1')).toMatchObject({ status: 'resolved', answers: [{ text: 'Custom' }] })
  })
  it('starts a turn and accumulates assistant text deltas in sequence order', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 2, chunk: 'Hello' }))
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 3, chunk: ' world' }))

    expect(state.status).toBe('streaming')
    expect(state.text).toBe('Hello world')
    expect(state.lastSequence).toBe(3)
  })

  it('ignores stale sequence numbers and events for other conversations', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 3, chunk: 'new' }))
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 2, chunk: ' stale' }))
    state = chatTurnReducer(state, event({
      type: 'assistant_text_delta',
      sequence: 4,
      conversationId: 'conv-2',
      chunk: ' other',
    }))

    expect(state.text).toBe('new')
    expect(state.lastSequence).toBe(3)
  })

  it('queues thinking_done before the matching delta and replays it', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({ type: 'thinking_done', sequence: 2, blockId: 'reasoning-1' }))
    expect(state.thinkingBlocks.get('reasoning-1')).toBeUndefined()
    expect(state.pendingThinkingEnds.has('reasoning-1')).toBe(true)

    state = chatTurnReducer(state, event({
      type: 'thinking_delta',
      sequence: 3,
      blockId: 'reasoning-1',
      chunk: 'Planned steps',
    }))

    expect(state.thinkingBlocks.get('reasoning-1')).toEqual({
      blockId: 'reasoning-1',
      content: 'Planned steps',
      done: true,
      firstSeenSequence: 3,
    })
    expect(state.pendingThinkingEnds.size).toBe(0)
  })

  it('marks all thinking blocks done on completion and failure', () => {
    let completed = createEmptyChatTurnState('conv-1')
    completed = chatTurnReducer(completed, event({ type: 'turn_started', sequence: 1 }))
    completed = chatTurnReducer(completed, event({
      type: 'thinking_delta',
      sequence: 2,
      blockId: 'reasoning-1',
      chunk: 'Still thinking',
    }))
    completed = chatTurnReducer(completed, event({ type: 'turn_completed', sequence: 3 }))

    expect(completed.status).toBe('completed')
    expect(completed.thinkingBlocks.get('reasoning-1')?.done).toBe(true)

    let failed = createEmptyChatTurnState('conv-1')
    failed = chatTurnReducer(failed, event({ type: 'turn_started', sequence: 1 }))
    failed = chatTurnReducer(failed, event({
      type: 'thinking_delta',
      sequence: 2,
      blockId: 'reasoning-1',
      chunk: 'Still thinking',
    }))
    failed = chatTurnReducer(failed, event({
      type: 'turn_failed',
      sequence: 3,
      errorType: 'api',
      message: 'Provider failed',
      retryable: true,
    }))

    expect(failed.status).toBe('failed')
    expect(failed.error?.message).toBe('Provider failed')
    expect(failed.thinkingBlocks.get('reasoning-1')?.done).toBe(true)
  })

  it('preserves partial output and Retry when Hermes times out after retry status', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({ type: 'assistant_text_delta', sequence: 2, chunk: 'Partial answer' }))
    state = chatTurnReducer(state, event({ type: 'activity_changed', sequence: 3, state: 'thinking', label: 'Hermes connection recovery 5/5' }))
    expect(state.activity?.label).toBe('Hermes connection recovery 5/5')
    state = chatTurnReducer(state, event({ type: 'turn_failed', sequence: 4, errorType: 'timeout', message: 'Hermes stopped', retryable: true }))
    expect(state.status).toBe('failed')
    expect(state.text).toBe('Partial answer')
    expect(state.error).toMatchObject({ type: 'timeout', retryable: true })
  })

  it('records tool calls, model, activity, and cost', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({ type: 'model_changed', sequence: 2, model: 'gpt-5-mini' }))
    state = chatTurnReducer(state, event({
      type: 'activity_changed',
      sequence: 3,
      state: 'tool',
      label: 'Running browser_snapshot',
      toolName: 'browser_snapshot',
      serverName: 'Browser',
    }))
    state = chatTurnReducer(state, event({
      type: 'tool_finished',
      sequence: 4,
      toolName: 'browser_snapshot',
      serverName: 'Browser',
      args: { tab: 'active' },
      result: 'Snapshot captured',
      success: true,
    }))
    state = chatTurnReducer(state, event({
      type: 'cost_updated',
      sequence: 5,
      inputTokens: 100,
      outputTokens: 25,
      totalCostUsd: 0.01,
    }))

    expect(state.model).toBe('gpt-5-mini')
    expect(state.activity).toEqual({
      state: 'tool',
      label: 'Running browser_snapshot',
      toolName: 'browser_snapshot',
      serverName: 'Browser',
    })
    expect(state.toolCalls).toEqual([{
      id: undefined,
      toolName: 'browser_snapshot',
      serverName: 'Browser',
      args: { tab: 'active' },
      result: 'Snapshot captured',
      success: true,
      resultImages: undefined,
      inProgress: false,
      firstSeenSequence: 4,
    }])
    expect(state.cost).toEqual({
      inputTokens: 100,
      outputTokens: 25,
      totalCostUsd: 0.01,
    })
  })

  it('inserts an in-progress placeholder on tool_started and resolves it on tool_finished', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({
      type: 'tool_started',
      sequence: 2,
      id: 'call-1',
      name: 'read_file',
      input: { path: 'a.ts' },
      serverName: 'claude-cli',
    }))

    expect(state.toolCalls).toEqual([{
      id: 'call-1',
      toolName: 'read_file',
      serverName: 'claude-cli',
      args: { path: 'a.ts' },
      result: '',
      success: true,
      inProgress: true,
      firstSeenSequence: 2,
    }])

    state = chatTurnReducer(state, event({
      type: 'tool_finished',
      sequence: 3,
      id: 'call-1',
      toolName: 'read_file',
      serverName: 'claude-cli',
      result: 'file contents',
      success: true,
    }))

    expect(state.toolCalls).toEqual([{
      id: 'call-1',
      toolName: 'read_file',
      serverName: 'claude-cli',
      args: undefined,
      result: 'file contents',
      success: true,
      resultImages: undefined,
      inProgress: false,
      firstSeenSequence: 2,
    }])
  })

  it('updates duplicate tool_finished events with the same id', () => {
    let state = createEmptyChatTurnState('conv-1')
    state = chatTurnReducer(state, event({ type: 'turn_started', sequence: 1 }))
    state = chatTurnReducer(state, event({
      type: 'tool_finished',
      sequence: 2,
      id: 'tool-1',
      toolName: 'read_file',
      result: 'old',
      success: true,
    }))
    state = chatTurnReducer(state, event({
      type: 'tool_finished',
      sequence: 3,
      id: 'tool-1',
      toolName: 'read_file',
      result: 'new',
      success: false,
    }))

    expect(state.toolCalls).toEqual([{
      id: 'tool-1',
      toolName: 'read_file',
      serverName: undefined,
      args: undefined,
      result: 'new',
      success: false,
      resultImages: undefined,
      inProgress: false,
      firstSeenSequence: 2,
    }])
  })
})
