import { getAgentConfig } from './agents'
import {
  NO_PROVIDER_CONFIGURED_MESSAGE,
  getProviderForAgent,
  getProviderCredential,
  streamProviderMessage,
} from './providers'
import type { ProviderMessage } from './provider-core-types'
import type { OutputTokenSetting } from '../shared/output-budget'
import { OutputBudgetRecovery, providerFinishReason, resolveOutputBudget } from './output-budget'
import { getCachedCatalog } from './model-catalog'
import { estimateToolRequestTokens } from './tool-loop-context'
import { createProviderCancellationGuard } from './provider-stream-state'
import { assertConversationStartsAllowed } from './emergency-stop'

export interface AgentTurnOptions {
  /** Omit for a bare-model turn — no agent config is resolved, so no skills apply either
   *  (skill access is strictly agent-gated; there is no "skills for a bare model" mode). */
  agentId?: string
  projectId?: string | null
  /** Persisted chat identity for credential authorization; distinct from requestId. */
  conversationId?: string | null
  fallbackModel: string
  taskContent: string
  /** Used as the provider-request conversation id — must be unique per call. */
  requestId: string
  generationOptions: { temperature: number; maxTokens?: OutputTokenSetting; thinkingEffort?: string }
  onChunk: (chunk: string) => void
  /** Overrides the agent's configured system prompt entirely, if set. */
  systemPromptOverride?: string
  globalPrompt?: string
}

/**
 * Sends a single bounded turn to a specific agent using its configured provider, with one retry
 * if no output was emitted on the first attempt (avoids duplicating partial streamed output).
 * Extracted from orchestrator.ts's callSpecialist so both the multi-agent orchestrator and the
 * automated workflow executor share one "call an agent, get its full response" primitive rather
 * than each re-implementing provider dispatch + retry-on-empty-stream separately.
 */
export async function runAgentTurn(opts: AgentTurnOptions): Promise<string> {
  const { agentId, projectId, conversationId, fallbackModel, taskContent, requestId, generationOptions, onChunk, systemPromptOverride } = opts

  // No agentId → bare-model turn: skip agent/skill config resolution entirely rather than
  // passing a sentinel through getAgentConfig. cfg stays null, and the fallbacks below already
  // handle a null cfg gracefully (they were written for "agent config unavailable", which this
  // now legitimately is, not just a defensive fallback for the impossible case).
  const cfg = agentId ? getAgentConfig(agentId) : null
  const agentModel = typeof cfg?.model === 'string' && cfg.model !== 'default' ? cfg.model : fallbackModel
  const { provider, model } = getProviderForAgent(agentModel)
  const credential = getProviderCredential(provider, { projectId, agentId, conversationId })
  if (!credential) {
    throw new Error(NO_PROVIDER_CONFIGURED_MESSAGE)
  }

  const systemContent = systemPromptOverride ?? (typeof cfg?.systemPrompt === 'string'
    ? `${cfg.systemPrompt}\n\nYou are a specialist in the team. Answer concisely and factually.`
    : 'You are a specialist AI assistant. Answer concisely and factually.')

  const messages: ProviderMessage[] = [
    { role: 'system', content: (opts.globalPrompt ? `${opts.globalPrompt}\n\n` : '') + systemContent },
    { role: 'user', content: taskContent },
  ]

  let chunksEmitted = 0
  const wrappedOnChunk = (chunk: string) => {
    chunksEmitted++
    onChunk(chunk)
  }

  const thinkingEffort = generationOptions.thinkingEffort ?? (typeof cfg?.thinkingEffort === 'string' ? cfg.thinkingEffort : undefined)
  const budget = resolveOutputBudget({ provider, model, setting: generationOptions.maxTokens, thinkingEffort,
    catalog: getCachedCatalog(), minimumInputTokens: estimateToolRequestTokens(messages, []) })
  const resolvedGeneration = { ...generationOptions, thinkingEffort, maxTokens: budget.initialTokens }
  const cancellation = createProviderCancellationGuard(requestId)
  const assertActive = () => { cancellation.assertActive(); assertConversationStartsAllowed() }
  const recovery = new OutputBudgetRecovery({ budget, provider, model, hasVisibleText: () => chunksEmitted > 0,
    assertActive, onRetry: (tokens) => { resolvedGeneration.maxTokens = tokens } })
  const attempt = () => recovery.run(messages, [], (prepared) =>
    streamProviderMessage(provider, credential, model, prepared, requestId, wrappedOnChunk, resolvedGeneration))
  try {
    try {
      return await attempt()
    } catch (firstError) {
      assertActive()
      if (chunksEmitted === 0 && providerFinishReason(firstError) !== 'length') {
        return await attempt()
      }
      throw firstError
    }
  } finally {
    cancellation.dispose()
  }
}
