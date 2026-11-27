import { resolveContextLimit, contextInputBudget, type ContextBudgetReport } from '../shared/context-budget'
import { buildContextBudgetReport, assertContextFits, reduceOptionalContext, contextBackendError, type ContextComposition } from './context-budget'
import type { WebContents } from 'electron'
import {
  PROVIDERS,
  streamProviderMessage,
  sendOpenAIMessage,
  sendOpenAIWithToolsResilient,
  sendOpenAIWithToolsStream,
  sendAnthropicMessage,
  sendAnthropicMessagesStream,
  sendAnthropicWithTools,
  sendAnthropicWithToolsStream,
  sendAzureMessage,
  sendAzureWithTools,
  sendAzureWithToolsStream,
  getAzureEndpoint,
  toOpenAICompatibleMessages,
  type ProviderMessage,
} from './providers'
import { runProviderMcpToolLoop } from './tool-loop'
import type { ModelToolStreamCaller, ToolLoopToolFinishedEvent, ToolLoopToolStartedEvent } from './tool-loop'
import type { McpExecutionPolicy } from './mcp'
import { callWithResilience } from './provider-resilience'
import type { ToolDefinition, ToolChoice, ProviderNonStreamResult } from './provider-types'
import type { InlineHandler, MobileChatActivity } from './chat-context-builder'
import { resolveToolsSupported, resolveVisionSupported } from '../shared/models'
import { OPENAI_COMPATIBLE_PROVIDERS } from './provider-registry'
import { describeImagesAsText } from './image-fallback'
import { getCachedCatalog } from './model-catalog'
import { debugLog } from './debug-mode'
import { PROVIDER_THINKING_SUPPORT } from '../shared/types'
import type { ProviderCredentialInput } from './credential-vault'
import type { Citation } from '../shared/citations'
import { countProviderInputTokens } from './token-counting'
import type { TokenCount } from '../shared/token-usage'
import { compactToolLoopContext, estimateToolRequestTokens, type ToolLoopOptions } from './tool-loop-context'
import type { OutputTokenSetting } from '../shared/output-budget'
import { OutputBudgetRecovery, resolveOutputBudget } from './output-budget'
import { createProviderCancellationGuard } from './provider-stream-state'
import { assertConversationStartsAllowed } from './emergency-stop'

export type ProviderDispatchOptions = {
  providerName: string
  providerModel: string
  /** Opaque vault reference used by production callers. */
  credential?: ProviderCredentialInput
  /** @deprecated Test/legacy compatibility only; production callers must use credential. */
  byokKey?: ProviderCredentialInput
  chatMessages: ProviderMessage[]
  toolDefs: ToolDefinition[]
  toolMap: Map<string, { serverId: string; toolName: string }>
  effectiveAgentId: string | null
  agenticMode: boolean
  wikiInlineHandlers: Map<string, InlineHandler>
  toolDirective: string
  generationOptions: { temperature: number; maxTokens?: OutputTokenSetting; thinkingEffort?: string }
  conversationId: string
  webContents: WebContents | undefined
  sendChunk: (chunk: string) => void
  sendActivity: (a: MobileChatActivity) => void
  onModel?: (model: string) => void
  onUsage?: (usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }) => void
  onCitations?: (citations: Citation[]) => void
  onPreflightUsage?: (count: TokenCount) => void
  systemPrompt: string
  onThinkingChunk?: (blockId: string, chunk: string) => void
  onThinkingEnd?: (blockId: string) => void
  onToolFinished?: (event: ToolLoopToolFinishedEvent) => void
  onToolStarted?: (event: ToolLoopToolStartedEvent) => void
  toolPolicy?: { preApproved: string[]; alwaysAsk: string[]; neverAllow: string[] }
  fullAutoApprove?: boolean
  forceFirstToolChoice?: boolean
  mcpPolicy?: McpExecutionPolicy
  onInterrupted?: () => void
  shouldStopToolLoop?: () => boolean
  toolHooks?: import('./tool-hooks').ToolHookContext
  imageDescriptionCache?: import('./image-fallback').ImageDescriptionCache
  contextComposition?: ContextComposition
  onBudgetReport?: (report: ContextBudgetReport) => void
  prepareHistory?: (availableTokens: number, generate: (prompt: string) => Promise<string>) => Promise<ProviderMessage[]>
  onProviderHistory?: (messages: ProviderMessage[]) => void
}

function makeActivityHandler(sendActivity: (a: MobileChatActivity) => void) {
  return (event: { type: 'thinking' } | { type: 'tool'; name: string; server: string }) => {
    if (event.type === 'tool') {
      sendActivity({ state: 'tool', label: `Running ${event.name}`, toolName: event.name, serverName: event.server })
    } else {
      sendActivity({ state: 'thinking', label: 'Thinking' })
    }
  }
}

/**
 * Keeps transient retry behavior for streamed tool rounds, but never retries a
 * request after it has already exposed text to the UI. Retrying at that point
 * would duplicate the narration and break the visible chronology.
 */
function makeStreamingToolRoundCaller(
  request: (
    messages: ProviderMessage[],
    tools: ToolDefinition[] | undefined,
    choice: ToolChoice,
    onChunk: (chunk: string) => void,
  ) => Promise<ProviderNonStreamResult>,
): ModelToolStreamCaller {
  return (messages, tools, choice, onChunk) => {
    let emitted = false
    return callWithResilience(
      (effectiveChoice) => request(messages, tools, effectiveChoice, (chunk) => {
        if (chunk.trim()) emitted = true
        onChunk(chunk)
      }).catch((error) => {
        if (emitted) {
          throw Object.assign(new Error(`Provider stream interrupted after partial tool-round output: ${error instanceof Error ? error.message : String(error)}`, { cause: error }), error)
        }
        throw error
      }),
      choice,
    )
  }
}


export async function dispatchToProvider(opts: ProviderDispatchOptions): Promise<string> {
  const cancellation = createProviderCancellationGuard(opts.conversationId)
  let report: ContextBudgetReport | undefined
  try {
    let captured = false
    const result = await dispatchProviderTurn({ ...opts, onBudgetReport: (value) => { report = value; opts.onBudgetReport?.(value) }, onProviderHistory: (messages) => {
      captured = messages.length > 0
      opts.onProviderHistory?.(messages)
    } }, cancellation.assertActive)
    if (!captured) opts.onProviderHistory?.([{ role: 'assistant', content: result }])
    return result
  } catch (error) {
    const detailed = contextBackendError(error, report)
    if (report) opts.onBudgetReport?.(report)
    throw detailed
  } finally {
    cancellation.dispose()
  }
}

async function dispatchProviderTurn(opts: ProviderDispatchOptions, assertActive: () => void): Promise<string> {
  const {
    providerName,
    providerModel,
    credential,
    byokKey: legacyByokKey,
    toolDefs,
    toolMap,
    effectiveAgentId,
    agenticMode,
    wikiInlineHandlers,
    toolDirective,
    generationOptions,
    conversationId,
    webContents,
    sendChunk: callerSendChunk,
    sendActivity,
    onModel,
    onUsage,
    onThinkingChunk: callerOnThinkingChunk,
    onThinkingEnd: callerOnThinkingEnd,
    onToolFinished,
    onToolStarted,
    toolPolicy,
    fullAutoApprove,
    forceFirstToolChoice,
    mcpPolicy,
  } = opts
  const byokKey = credential ?? legacyByokKey
  if (!byokKey) throw new Error('No provider credential reference supplied')
  let { chatMessages, systemPrompt } = opts
  let visibleText = false
  let directReasoning = ''
  let thinkingAttempt = 0
  const sendChunk = (chunk: string) => {
    if (chunk.trim()) visibleText = true
    callerSendChunk(chunk)
  }

  // Strip thinking effort for providers that don't support it (H5).
  // openrouter does not expose Anthropic extended thinking via its OpenAI-compatible endpoint.
  const thinkingSupport = PROVIDER_THINKING_SUPPORT[providerName]
  const effectiveGenerationOptions = { ...generationOptions, maxTokens: 4096 }
  if (
    effectiveGenerationOptions.thinkingEffort &&
    effectiveGenerationOptions.thinkingEffort !== 'disabled' &&
    thinkingSupport === false
  ) {
    debugLog('provider', `${providerName}: thinking not supported — stripping thinkingEffort=${effectiveGenerationOptions.thinkingEffort} model=${providerModel}`)
    webContents?.send('chat:activity-global', { label: `Thinking effort ignored: not supported by ${providerName}` })
    effectiveGenerationOptions.thinkingEffort = 'disabled'
  } else if (
    effectiveGenerationOptions.thinkingEffort &&
    effectiveGenerationOptions.thinkingEffort !== 'disabled' &&
    thinkingSupport === 'o-series-only' &&
    !/^o\d|^o-/.test(providerModel)
  ) {
    debugLog('provider', `${providerName}: thinking only supported for o-series models — stripping thinkingEffort=${effectiveGenerationOptions.thinkingEffort} model=${providerModel}`)
    effectiveGenerationOptions.thinkingEffort = 'disabled'
  }

  const catalog = getCachedCatalog()
  const toolsSupported = resolveToolsSupported(providerName, providerModel, catalog)
  const effectiveToolDefs = toolsSupported ? toolDefs : []
  const limit = resolveContextLimit({ backend: providerName, model: providerModel, catalog })
  let currentTask = [...chatMessages].reverse().find((m) => m.role === 'user')
  const requestMessages = (messages: ProviderMessage[]): ProviderMessage[] => {
    if (!effectiveToolDefs.length) return messages
    return messages[0]?.role === 'system'
      ? [{ role: 'system', content: `${messages[0].content}\n\n${toolDirective}` }, ...messages.slice(1)]
      : [{ role: 'system', content: toolDirective }, ...messages]
  }
  const initialBudget = resolveOutputBudget({ provider: providerName, model: providerModel, setting: generationOptions.maxTokens, catalog,
    thinkingEffort: effectiveGenerationOptions.thinkingEffort })
  const inputCapacity = contextInputBudget(limit, initialBudget.initialTokens)
  const reductions: string[] = []
  if (currentTask && opts.contextComposition?.optional.length) {
    const text = typeof currentTask.content === 'string' ? currentTask.content
      : (currentTask.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n')
    const reduced = reduceOptionalContext(text, opts.contextComposition.optional,
      estimateToolRequestTokens(requestMessages(chatMessages), effectiveToolDefs) - inputCapacity)
    reductions.push(...reduced.reductions)
    const replacement: ProviderMessage = { role: 'user', content: typeof currentTask.content === 'string' ? reduced.text
      : [{ type: 'text', text: reduced.text }, ...(currentTask.content ?? []).filter((part) => part.type !== 'text')] }
    chatMessages = chatMessages.map((message) => message === currentTask ? replacement : message)
    currentTask = replacement
  }
  const mandatoryMessages = [...chatMessages.filter((m) => m.role === 'system'), ...(currentTask ? [currentTask] : [])]
  const makeReport = (messages: ProviderMessage[], history: ProviderMessage[], outputReserve: number, status: ContextBudgetReport['status'] = 'preparing') =>
    buildContextBudgetReport({ backend: providerName, model: providerModel, limit, outputReserve, messages: requestMessages(messages),
      tools: effectiveToolDefs, history, composition: opts.contextComposition, reductions, status })
  const requiredReport = makeReport(mandatoryMessages, [], 1)
  opts.onBudgetReport?.(requiredReport)
  try { assertContextFits(requiredReport) } catch (error) { opts.onBudgetReport?.(requiredReport); throw error }
  const budget = resolveOutputBudget({ provider: providerName, model: providerModel, setting: generationOptions.maxTokens,
    thinkingEffort: effectiveGenerationOptions.thinkingEffort, catalog,
    minimumInputTokens: estimateToolRequestTokens(requestMessages(mandatoryMessages), effectiveToolDefs) })
  effectiveGenerationOptions.maxTokens = budget.initialTokens
  const catalogEntry = catalog.find((m) => m.id === providerModel)
  const loopOptions: ToolLoopOptions = {
    contextWindow: budget.contextWindow,
    maxOutputTokens: effectiveGenerationOptions.maxTokens,
    onHistory: opts.onProviderHistory,
    onInterrupted: opts.onInterrupted,
    shouldStop: opts.shouldStopToolLoop,
    toolHooks: opts.toolHooks,
    assertActive,
  }
  const toolSupportSource = providerName !== 'openrouter'
    ? 'catalog-lookup'
    : catalogEntry
      ? `openrouter-catalog caps=[${catalogEntry.capabilities.join(',')}]`
      : `openrouter-heuristic id="${providerModel.toLowerCase().replace(/^~/, '')}"`
  const hasToolLoop = effectiveToolDefs.length > 0
  const outputRecovery = new OutputBudgetRecovery({
    provider: providerName, model: providerModel, budget,
    hasVisibleText: () => visibleText,
    assertActive: () => { assertActive(); assertConversationStartsAllowed() },
    onRetry: (tokens) => {
      effectiveGenerationOptions.maxTokens = tokens
      loopOptions.maxOutputTokens = tokens
      directReasoning = ''
      thinkingAttempt++
      sendActivity({ state: 'thinking', label: `Automatic increased the output budget to ${tokens.toLocaleString('en-US')} tokens; retrying.` })
    },
  })
  loopOptions.outputRecovery = outputRecovery
  const generateSummary = async (prompt: string) => {
      let summary = ''
      await streamProviderMessage(providerName as import('./provider-core-types').ProviderName, byokKey, providerModel,
        [{ role: 'system', content: 'Produce a concise factual continuation summary in JSON. Do not use tools.' }, { role: 'user', content: prompt }],
        `${conversationId}:summary`, (chunk) => { summary += chunk }, { temperature: 0, maxTokens: 2048 })
      return summary
    }
  loopOptions.compact = (messages, tools, inputBudget, task) => compactToolLoopContext(messages, tools, inputBudget, task, generateSummary)
  if (opts.prepareHistory) {
    const reserved = estimateToolRequestTokens(requestMessages(mandatoryMessages), effectiveToolDefs)
    const available = Math.floor(budget.contextWindow * 0.9) - effectiveGenerationOptions.maxTokens - 512 - reserved
    if (available < 0) { const report = makeReport(mandatoryMessages, [], budget.initialTokens); opts.onBudgetReport?.(report); assertContextFits(report) }
    const history = await opts.prepareHistory(available, generateSummary)
    chatMessages = [...chatMessages.filter((m) => m.role === 'system'), ...history, ...(currentTask ? [currentTask] : [])]
  }
  debugLog('provider', `dispatch: provider=${providerName} model=${providerModel} toolsSupported=${toolsSupported} toolSupportSource=${toolSupportSource} toolDefs=${toolDefs.length} effectiveTools=${effectiveToolDefs.length} hasToolLoop=${hasToolLoop} agenticMode=${agenticMode}`)
  const inlineHandlers = wikiInlineHandlers.size > 0 ? wikiInlineHandlers : undefined
  const agentId = effectiveAgentId ?? 'default'
  const onActivity = makeActivityHandler(sendActivity)

  // When this model/endpoint can't actually call tools but the agent has tools configured
  // (toolDefs.length > 0), the system prompt built upstream still describes those tools as
  // available. Left uncorrected, models — especially ones with a strong "helpful assistant"
  // prior and no tool support (e.g. OpenRouter Hermes/Nous-family models) — will hallucinate
  // having performed the action instead of admitting they can't. Override that impression here,
  // where toolsSupported is actually known, rather than relying on the model to infer it.
  const noToolSupportNotice =
    !toolsSupported && toolDefs.length > 0
      ? '\n\nIMPORTANT: Despite any tool descriptions elsewhere in this prompt, this model/endpoint does ' +
        'not support tool calling in this conversation. You cannot read, write, or modify files, search ' +
        'the wiki, or call any other tool — you have no way to actually perform those actions. If the ' +
        'user asks you to do something that would require a tool, say plainly that this model does not ' +
        'support tool calling and suggest switching to a tool-capable model. Do NOT claim to have read, ' +
        'written, or otherwise acted on any file or system, and do NOT invent a result as if a tool had run.'
      : ''
  if (noToolSupportNotice) {
    chatMessages = chatMessages.map((m, i) =>
      i === 0 && m.role === 'system' ? { ...m, content: `${m.content as string}${noToolSupportNotice}` } : m,
    )
    systemPrompt = `${systemPrompt}${noToolSupportNotice}`
  }

  if (!toolsSupported) {
    chatMessages = chatMessages.map((message): ProviderMessage => message.role === 'tool'
      ? { role: 'user', content: message.images?.length
        ? [{ type: 'text', text: `[Historical tool result (${message.tool_call_id})]\n${message.content}` }, ...message.images.map((image) => ({ type: 'image_url' as const, image_url: { url: image.dataUrl } }))]
        : `[Historical tool result (${message.tool_call_id})]\n${message.content}` }
      : message.role === 'assistant' && message.tool_calls?.length
        ? { role: 'assistant', content: `${typeof message.content === 'string' ? message.content : ''}\n${message.tool_calls.map((call) => `Historical tool call: ${call.function.name}(${call.function.arguments})`).join('\n')}` }
        : message)
  }

  if (!OPENAI_COMPATIBLE_PROVIDERS.some((provider) => provider === providerName) && !resolveVisionSupported(providerName, providerModel)) {
    chatMessages = await describeImagesAsText(toOpenAICompatibleMessages(chatMessages), opts.imageDescriptionCache)
  }

  const history = chatMessages.slice(0, -1).filter((message) => message.role !== 'system')
  const report = makeReport(chatMessages, history, budget.initialTokens, 'ready')
  opts.onBudgetReport?.(report)
  try { assertContextFits(report) } catch (error) { opts.onBudgetReport?.(report); throw error }
  if (opts.onPreflightUsage) {
    const count = await countProviderInputTokens({
      providerName,
      model: providerModel,
      credential: byokKey,
      messages: requestMessages(chatMessages),
      tools: effectiveToolDefs,
      conversationId,
    })
    if (count) {
      report.quality = count.quality === 'provider' ? 'provider' : 'estimate'
      report.inputTokens = count.inputTokens
      report.remainingTokens = limit.tokens === null ? null : limit.tokens - report.inputTokens - report.outputReserve - report.headroom
      opts.onBudgetReport?.(report)
      opts.onPreflightUsage(count)
    }
  }

  const thinkingBlockId = (id: string) => thinkingAttempt ? `${id}-retry-${thinkingAttempt}` : id
  const thinkingCallbacks = {
    onThinkingChunk: (blockId: string, chunk: string) => {
      directReasoning += chunk
      if (callerOnThinkingChunk) {
        callerOnThinkingChunk(thinkingBlockId(blockId), chunk)
      } else {
        webContents?.send('chat:thinking-delta', { blockId: thinkingBlockId(blockId), chunk })
      }
    },
    onThinkingEnd: (blockId: string) => {
      if (callerOnThinkingEnd) {
        callerOnThinkingEnd(thinkingBlockId(blockId))
      } else {
        webContents?.send('chat:thinking-end', { blockId: thinkingBlockId(blockId) })
      }
    },
    onCitations: (citations: Citation[]) => opts.onCitations?.(citations),
  }

  if (providerName === 'anthropic') {
    debugLog('provider', `anthropic: path=${hasToolLoop ? 'tool-loop' : 'streaming'} model=${providerModel} thinkingEffort=${generationOptions.thinkingEffort ?? 'none'}`)
    if (hasToolLoop) {
      return runProviderMcpToolLoop(
        (msgs, tools, choice) =>
          callWithResilience(
            (c) => sendAnthropicWithTools(byokKey, providerModel, msgs, tools ?? [], c, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage, conversationId }),
            choice,
          ),
        chatMessages,
        effectiveToolDefs,
        toolMap,
        agentId,
        conversationId,
        webContents,
        sendChunk,
        onModel,
        agenticMode,
        inlineHandlers,
        toolDirective,
        onActivity,
        undefined,
        toolPolicy,
        onToolFinished,
        fullAutoApprove,
        forceFirstToolChoice,
        onUsage,
        async (msgs, onChunk) => {
          await sendAnthropicMessagesStream(conversationId, byokKey, providerModel, msgs, onChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks })
        },
        onToolStarted,
        makeStreamingToolRoundCaller((msgs, tools, choice, onChunk) =>
          sendAnthropicWithToolsStream(byokKey, providerModel, msgs, tools ?? [], choice, onChunk, {
            ...effectiveGenerationOptions,
            ...thinkingCallbacks,
            onUsage,
            conversationId,
          })
        ),
        mcpPolicy,
        loopOptions,
      )
    }
    sendActivity({ state: 'thinking', label: 'Generating response' })
    return outputRecovery.run(chatMessages, [], (msgs) => sendAnthropicMessage(
      conversationId,
      byokKey,
      providerModel,
      msgs.slice(1),
      systemPrompt,
      sendChunk,
      { ...effectiveGenerationOptions, ...thinkingCallbacks },
    ))
  }

  if (providerName === 'openai') {
    debugLog('provider', `openai: path=${hasToolLoop ? 'tool-loop' : 'streaming'} model=${providerModel}`)
    if (hasToolLoop) {
      return runProviderMcpToolLoop(
        (msgs, tools, choice) =>
          callWithResilience(
            (c) => sendOpenAIWithToolsResilient(byokKey, providerModel, msgs, tools ?? [], c, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage, conversationId }),
            choice,
          ),
        chatMessages,
        effectiveToolDefs,
        toolMap,
        agentId,
        conversationId,
        webContents,
        sendChunk,
        onModel,
        agenticMode,
        inlineHandlers,
        toolDirective,
        onActivity,
        undefined,
        toolPolicy,
        onToolFinished,
        fullAutoApprove,
        forceFirstToolChoice,
        onUsage,
        async (msgs, onChunk) => {
          await sendOpenAIMessage(conversationId, byokKey, providerModel, toOpenAICompatibleMessages(msgs), onChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage })
        },
        onToolStarted,
        makeStreamingToolRoundCaller((msgs, tools, choice, onChunk) =>
          sendOpenAIWithToolsStream(byokKey, providerModel, msgs, tools ?? [], choice, onChunk, {
            ...effectiveGenerationOptions,
            ...thinkingCallbacks,
            onUsage,
            conversationId,
          })
        ),
        mcpPolicy,
        loopOptions,
      )
    }
    sendActivity({ state: 'thinking', label: 'Generating response' })
    return outputRecovery.run(chatMessages, [], (msgs) => sendOpenAIMessage(conversationId, byokKey, providerModel, msgs, sendChunk, {
      ...effectiveGenerationOptions,
      ...thinkingCallbacks,
      onUsage,
    }))
  }

  // OpenAI-compatible providers (OpenRouter, Groq, Mistral, Gemini, xAI)
  if (OPENAI_COMPATIBLE_PROVIDERS.some((provider) => provider === providerName)) {
    const providerCfg = PROVIDERS.find((p) => p.name === providerName)
    const baseUrl = providerCfg?.baseUrl
    let imageNoticeSent = false
    const fallbackImages = async (msgs: ProviderMessage[]): Promise<ProviderMessage[]> => {
      if (providerName !== 'deepseek') return describeImagesAsText(toOpenAICompatibleMessages(msgs), opts.imageDescriptionCache)
      const converted = toOpenAICompatibleMessages(msgs)
      if (!converted.some((m) => m.role !== 'tool' && Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url'))) return converted
      if (!imageNoticeSent) {
        sendActivity({ state: 'thinking', label: `${providerModel} cannot read images; sending OCR text. Switch to deepseek-flash for vision.` })
        imageNoticeSent = true
      }
      return describeImagesAsText(converted, opts.imageDescriptionCache)
    }
    const prepareImages = (msgs: ProviderMessage[]) => !resolveVisionSupported(providerName, providerModel) ? fallbackImages(msgs) : Promise.resolve(msgs)
    const isImageError = (err: Error) => err.message.includes('No endpoints found that support image input') || (providerName === 'deepseek' && /image/i.test(err.message) && /not support|unsupported/i.test(err.message))
    chatMessages = await prepareImages(chatMessages)
    debugLog('provider', `${providerName}: path=${hasToolLoop ? 'tool-loop' : 'streaming'} model=${providerModel} baseUrl=${baseUrl ?? 'default'}`)
    if (hasToolLoop) {
      // Some OpenRouter models don't support tool use or image input. If the
      // first call fails with those specific errors, retry gracefully so the
      // user gets a response instead of a hard failure.
      const caller = (msgs: ProviderMessage[], tools: ToolDefinition[] | undefined, choice: ToolChoice): Promise<ProviderNonStreamResult> =>
        callWithResilience(async (c) => {
          try {
            return await sendOpenAIWithToolsResilient(byokKey, providerModel, await prepareImages(msgs), tools ?? (providerName === 'deepseek' ? effectiveToolDefs : []), c, { ...effectiveGenerationOptions, ...(providerName === 'deepseek' && c === 'none' ? { thinkingEffort: 'disabled' } : {}), ...thinkingCallbacks, onUsage, conversationId }, baseUrl)
          } catch (err) {
            if (!(err instanceof Error)) throw err
            if (err.message.includes('No endpoints found that support tool use')) {
              debugLog('provider', `${providerName}: tool-use not supported by endpoint — retrying without tools model=${providerModel}`)
              const text = await sendOpenAIMessage(conversationId, byokKey, providerModel, msgs, sendChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage }, baseUrl)
              return { content: text, toolCalls: [] }
            }
            if (isImageError(err)) {
              debugLog('provider', `${providerName}: image input not supported by endpoint — retrying with text-only model=${providerModel}`)
              const text = await sendOpenAIMessage(conversationId, byokKey, providerModel, await fallbackImages(msgs), sendChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage }, baseUrl)
              return { content: text, toolCalls: [] }
            }
            throw err
          }
        }, choice)
      const streamingToolCaller = makeStreamingToolRoundCaller(async (msgs, tools, choice, onChunk) =>
        sendOpenAIWithToolsStream(byokKey, providerModel, await prepareImages(msgs), tools ?? [], choice, onChunk, {
          ...effectiveGenerationOptions,
          ...thinkingCallbacks,
          onUsage,
          conversationId,
        }, baseUrl).catch(async (err) => {
          if (!(err instanceof Error)) throw err
          if (err.message.includes('No endpoints found that support tool use')) {
            debugLog('provider', `${providerName}: streamed tool use not supported by endpoint — retrying without tools model=${providerModel}`)
            const text = await sendOpenAIMessage(conversationId, byokKey, providerModel, msgs, onChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage }, baseUrl)
            return { content: text, toolCalls: [] }
          }
          if (isImageError(err)) {
            debugLog('provider', `${providerName}: streamed image input not supported — retrying with text-only model=${providerModel}`)
            const text = await sendOpenAIMessage(conversationId, byokKey, providerModel, await fallbackImages(msgs), onChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage }, baseUrl)
            return { content: text, toolCalls: [] }
          }
          throw err
        })
      )
      return runProviderMcpToolLoop(
        caller,
        chatMessages,
        effectiveToolDefs,
        toolMap,
        agentId,
        conversationId,
        webContents,
        sendChunk,
        onModel,
        agenticMode,
        inlineHandlers,
        toolDirective,
        onActivity,
        undefined,
        toolPolicy,
        onToolFinished,
        fullAutoApprove,
        forceFirstToolChoice,
        onUsage,
        async (msgs, onChunk) => {
          if (providerName === 'deepseek') {
            // Keep schemas available to the API parser while explicitly disabling
            // new tool calls for the final answer.
            return await sendOpenAIWithToolsStream(byokKey, providerModel, await prepareImages(msgs), effectiveToolDefs, 'none', onChunk, {
              ...effectiveGenerationOptions, thinkingEffort: 'disabled', ...thinkingCallbacks, onUsage, conversationId,
            }, baseUrl)
          }
          await sendOpenAIMessage(conversationId, byokKey, providerModel, await prepareImages(msgs), onChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage }, baseUrl)
        },
        onToolStarted,
        streamingToolCaller,
        mcpPolicy,
        loopOptions,
      )
    }
    sendActivity({ state: 'thinking', label: 'Generating response' })
    const recordDirectHistory = (content: string) => {
      if (providerName === 'deepseek') opts.onProviderHistory?.([{ role: 'assistant', content, reasoning_content: directReasoning }])
      return content
    }
    try {
      return recordDirectHistory(await outputRecovery.run(chatMessages, [], (msgs) => sendOpenAIMessage(conversationId, byokKey, providerModel, msgs, sendChunk, {
        ...effectiveGenerationOptions,
        ...thinkingCallbacks,
        onUsage,
      }, baseUrl)))
    } catch (err) {
      if (err instanceof Error && isImageError(err)) {
        directReasoning = ''
        return recordDirectHistory(await outputRecovery.run(await fallbackImages(chatMessages), [], (msgs) => sendOpenAIMessage(conversationId, byokKey, providerModel, msgs, sendChunk, { ...effectiveGenerationOptions, ...thinkingCallbacks, onUsage, onCitations: opts.onCitations }, baseUrl)))
      }
      throw err
    }
  }

  // Azure
  const azureEndpoint = getAzureEndpoint()
  if (!azureEndpoint) {
    debugLog('provider', `azure: endpoint not configured — aborting model=${providerModel}`)
    throw new Error('Azure endpoint not configured')
  }
  debugLog('provider', `azure: path=${hasToolLoop ? 'tool-loop' : 'streaming'} model=${providerModel} endpoint=${azureEndpoint.slice(0, 40)}`)
  if (hasToolLoop) {
    return runProviderMcpToolLoop(
      (msgs, tools, choice) =>
        callWithResilience(
          (c) => sendAzureWithTools(byokKey, azureEndpoint, providerModel, msgs, tools ?? [], c, { ...effectiveGenerationOptions, onUsage, onCitations: opts.onCitations, conversationId }),
          choice,
        ),
      chatMessages,
      effectiveToolDefs,
      toolMap,
      agentId,
      conversationId,
      webContents,
      sendChunk,
      onModel,
      agenticMode,
      inlineHandlers,
      toolDirective,
      onActivity,
      undefined,
      toolPolicy,
      onToolFinished,
      fullAutoApprove,
      forceFirstToolChoice,
      onUsage,
      async (msgs, onChunk) => {
        await sendAzureMessage(conversationId, byokKey, azureEndpoint, providerModel, toOpenAICompatibleMessages(msgs), onChunk, { ...effectiveGenerationOptions, onCitations: opts.onCitations })
      },
      onToolStarted,
      makeStreamingToolRoundCaller((msgs, tools, choice, onChunk) =>
        sendAzureWithToolsStream(byokKey, azureEndpoint, providerModel, msgs, tools ?? [], choice, onChunk, {
          ...effectiveGenerationOptions,
          onUsage,
          onCitations: opts.onCitations,
          conversationId,
        })
      ),
      mcpPolicy,
      loopOptions,
    )
  }
  sendActivity({ state: 'thinking', label: 'Generating response' })
  return outputRecovery.run(chatMessages, [], (msgs) => sendAzureMessage(
    conversationId,
    byokKey,
    azureEndpoint,
    providerModel,
    msgs,
    sendChunk,
    { ...effectiveGenerationOptions, onCitations: opts.onCitations },
  ))
}
