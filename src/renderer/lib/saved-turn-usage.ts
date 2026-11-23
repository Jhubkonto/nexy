import type { ChatMessage, CliCostSummary } from '../hooks/chat-types'

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Restore only the latest request's usage; never substitute an earlier turn's totals. */
export function getSavedTurnUsage(messages: ChatMessage[]): CliCostSummary | null {
  let request: ChatMessage | undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'user') {
      request = messages[index]
      break
    }
  }
  if (!request?.contextSnapshot) return null
  try {
    const usage: unknown = JSON.parse(request.contextSnapshot)?.turnTotal
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
    const value = usage as Record<string, unknown>
    if (!isCount(value.inputTokens) || !isCount(value.outputTokens) || !isCount(value.totalCostUsd)
      || (value.quality !== 'provider' && value.quality !== 'tokenizer' && value.quality !== 'estimate')
      || typeof value.source !== 'string') return null
    return {
      inputTokens: value.inputTokens,
      outputTokens: value.outputTokens,
      totalCostUsd: value.totalCostUsd,
      quality: value.quality,
      source: value.source,
      ...(isCount(value.requestCount) ? { requestCount: value.requestCount } : {}),
      ...(isCount(value.cachedInputTokens) ? { cachedInputTokens: value.cachedInputTokens } : {}),
      ...(isCount(value.reasoningTokens) ? { reasoningTokens: value.reasoningTokens } : {}),
      ...(typeof value.complete === 'boolean' ? { complete: value.complete } : {}),
    }
  } catch {
    return null
  }
}
