import { beforeEach, describe, expect, it } from 'vitest'
import type { ChatTurnEvent } from '../../shared/chat-turn-types'
import { chatTurnReducer, createEmptyChatTurnState } from '../hooks/chat-turn-reducer'

describe('production thinking lifecycle', () => {
  let state = createEmptyChatTurnState('conv')
  let sequence = 0
  function send(payload: Record<string, unknown> & { type: ChatTurnEvent['type'] }) {
    state = chatTurnReducer(state, {
      conversationId: 'conv', turnId: 'turn', timestamp: 1000, sequence: ++sequence, ...payload,
    } as ChatTurnEvent)
  }
  beforeEach(() => {
    state = createEmptyChatTurnState('conv')
    sequence = 0
    send({ type: 'turn_started' })
  })

  it('finishes a block after its content arrives', () => {
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'Reasoning' })
    send({ type: 'thinking_done', blockId: 'a' })
    expect(state.thinkingBlocks.get('a')).toMatchObject({ content: 'Reasoning', done: true })
  })

  it('replays completion that arrives before content', () => {
    send({ type: 'thinking_done', blockId: 'a' })
    expect(state.thinkingBlocks.has('a')).toBe(false)
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'Reasoning' })
    expect(state.thinkingBlocks.get('a')).toMatchObject({ content: 'Reasoning', done: true })
    expect(state.pendingThinkingEnds.size).toBe(0)
  })

  it('accumulates multiple chunks', () => {
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'Part 1. ' })
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'Part 2.' })
    send({ type: 'thinking_done', blockId: 'a' })
    expect(state.thinkingBlocks.get('a')).toMatchObject({ content: 'Part 1. Part 2.', done: true })
  })

  it('closes every live block and clears queued completions', () => {
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'One' })
    send({ type: 'thinking_delta', blockId: 'b', chunk: 'Two' })
    send({ type: 'thinking_done', blockId: 'missing' })
    send({ type: 'turn_completed' })
    expect([...state.thinkingBlocks.values()].map(({ done }) => done)).toEqual([true, true])
    expect(state.pendingThinkingEnds.size).toBe(0)
    expect(state.status).toBe('completed')
  })

  it('ignores late completion events after closing', () => {
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'Content' })
    send({ type: 'turn_completed' })
    const closed = state
    send({ type: 'thinking_done', blockId: 'missing' })
    expect(state).toBe(closed)
  })

  it('ignores late chunks after closing', () => {
    send({ type: 'turn_completed' })
    const closed = state
    send({ type: 'thinking_delta', blockId: 'a', chunk: 'Late' })
    expect(state).toBe(closed)
    expect(state.thinkingBlocks.size).toBe(0)
  })
})
