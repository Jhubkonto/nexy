import { describe, expect, it } from 'vitest'
import { getSavedTurnUsage } from '../lib/saved-turn-usage'
import type { ChatMessage } from '../hooks/chat-types'

const usage = {
  inputTokens: 28359, outputTokens: 290, totalCostUsd: 0,
  quality: 'provider', source: 'codex-cli', requestCount: 1,
  cachedInputTokens: 20000, reasoningTokens: 25, complete: true,
}
const request = (contextSnapshot?: string): ChatMessage => ({
  id: 'request', role: 'user', content: 'Hello', timestamp: 1, contextSnapshot,
})

describe('saved turn usage', () => {
  it('restores the latest request including usage metadata', () => {
    expect(getSavedTurnUsage([
      request(JSON.stringify({ turnTotal: { ...usage, inputTokens: 118126 } })),
      request(JSON.stringify({ turnTotal: usage })),
      { id: 'reply', role: 'assistant', content: 'Hi', timestamp: 2 },
    ])).toEqual(usage)
  })

  it.each([undefined, '{', 'null', '{}', JSON.stringify({ estimatedTokens: 20240, serverInputTokens: 28359 })])(
    'does not substitute older totals or initial estimates when latest snapshot is %s', (snapshot) => {
      expect(getSavedTurnUsage([
        request(JSON.stringify({ turnTotal: usage })), request(snapshot),
      ])).toBeNull()
    },
  )

  it.each([
    null, [], { ...usage, inputTokens: -1 }, { ...usage, outputTokens: '290' },
    { ...usage, totalCostUsd: null }, { ...usage, quality: 'unknown' },
    { ...usage, source: null }, { ...usage, quality: ['provider'] },
  ])('ignores invalid saved totals: %j', (turnTotal) => {
    expect(getSavedTurnUsage([request(JSON.stringify({ turnTotal }))])).toBeNull()
  })

  it('does not use assistant snapshots as request usage', () => {
    expect(getSavedTurnUsage([{
      ...request(JSON.stringify({ turnTotal: usage })), role: 'assistant',
    }])).toBeNull()
    expect(getSavedTurnUsage([])).toBeNull()
  })
})
