import type { ProviderMessage } from './provider-core-types'
import { validContinuationExchange } from '../shared/conversation-continuity'

/** Stored separately from display text so exact reasoning and tool pairing survive reloads. */
export function serializeProviderHistory(messages: ProviderMessage[], provider = 'deepseek'): string | null {
  if (!messages.length) return null
  const encoded = JSON.stringify({ version: 1, provider, messages })
  return parseProviderHistory(encoded) ? encoded : null
}

export function parseProviderHistory(json: string | null | undefined): ProviderMessage[] | null {
  if (!json) return null
  try {
    const value = JSON.parse(json)
    if (value?.version !== undefined && value.version !== 1) return null
    if ((value?.provider !== 'deepseek' && !(value?.version === 1 && typeof value.provider === 'string'))
      || !validContinuationExchange(value.messages) || !value.messages.length) return null
    return value.messages as ProviderMessage[]
  } catch {
    return null
  }
}

export function restoreProviderHistory(messages: { role: string; content: string; providerHistory?: string | null; replay?: ProviderMessage[] }[], _provider?: string): ProviderMessage[] {
  return messages.flatMap((message): ProviderMessage[] => {
    if (message.role !== 'user' && message.role !== 'assistant') return []
    // replay holds submitted user attachments; assistant display text is authoritative.
    const submitted = message.role === 'user' ? message.replay?.find((entry) => entry.role === 'user')?.content : undefined
    return [{ role: message.role, content: submitted ?? message.content }]
  })
}

export function compatibleProviderHistory(messages: ProviderMessage[], provider?: string): ProviderMessage[] {
  return messages.map((message) => {
    if (message.role !== 'assistant' || provider === undefined || provider === 'deepseek') return message
    const rest = { ...message }
    delete rest.reasoning_content
    return rest
  })
}
