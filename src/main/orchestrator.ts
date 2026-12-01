import { resolveContextLimit, type ContextBudgetReport } from '../shared/context-budget'
import { buildContextBudgetReport, assertContextFits, reduceOptionalContext, type ContextComposition } from './context-budget'
import { BrowserWindow } from 'electron'
import { OutputBudgetRecovery, resolveOutputBudget } from './output-budget'
import type { OutputTokenSetting } from '../shared/output-budget'
import { getCachedCatalog } from './model-catalog'
import { estimateToolRequestTokens, toolLoopInputBudget, compactToolLoopContext } from './tool-loop-context'
import { randomUUID } from 'crypto'
import { getAgentConfig } from './agents'
import type { ProviderNonStreamResult, ToolDefinition } from './provider-types'
import {
  DEFAULT_PROVIDER_MODEL,
  NO_PROVIDER_CONFIGURED_MESSAGE,
  getProviderForAgent,
  getProviderCredential,
  streamProviderMessage,
  sendProviderWithTools,
  type MessageContent,
  type ProviderMessage,
  type ProviderName
} from './providers'
import { broadcastToMobile } from './ws-server'
import { startActivity, endActivity } from './activity-tracker'
import { runAgentTurn } from './agent-turn-runner'
import { addDelegationNode, createDelegationRun, isDelegationNodeCancelRequested, updateDelegationNode } from './delegation-registry'
import { abortActiveStream, createProviderCancellationGuard } from './provider-stream-state'
import { assertConversationStartsAllowed } from './emergency-stop'
import { hasUnexecutedToolMarkup, UNEXECUTED_TOOL_MESSAGE } from '../shared/unexecuted-tool-markup'

export const MAX_DELEGATION_DEPTH = 5

export interface OrchestratorAgent {
  agentId: string
  agentName: string
  agentIcon: string
  isPrimary: boolean
  sortOrder: number
}

export interface TeamActivityStep {
  stepId: string
  agentId: string
  agentName: string
  agentIcon: string
  task: string
  status: 'delegating' | 'done' | 'error' | 'cancelled'
  result?: string
  durationMs?: number
}

export interface OrchestratorOptions {
  projectId: string
  projectName: string
  leaderAgentId: string
  teamAgents: OrchestratorAgent[]
  conversationId: string
  window?: BrowserWindow
  selectedModel: string
  generationOptions: { temperature: number; maxTokens?: OutputTokenSetting; thinkingEffort?: string }
  maxDelegationDepth?: number
  showActivity?: boolean
  globalPrompt?: string
  leaderInstructions?: string
  contextComposition?: ContextComposition
  onBudgetReport?: (report: ContextBudgetReport) => void
  onHistory?: (messages: ProviderMessage[]) => void
  prepareHistory?: (available: number, generate: (prompt: string) => Promise<string>) => Promise<ProviderMessage[]>
}

const DELEGATE_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'delegate_to_agent',
    description:
      'Forward a sub-task to a team member specialist agent and receive their result before continuing.',
    parameters: {
      type: 'object',
      properties: {
        agent_id: {
          type: 'string',
          description: 'The exact agent ID of the team member to delegate to.'
        },
        task: {
          type: 'string',
          description: 'A clear, self-contained description of the sub-task for the specialist.'
        },
        context: {
          type: 'string',
          description: 'Optional extra context to pass to the specialist.'
        }
      },
      required: ['agent_id', 'task']
    }
  }
}

function buildTeamManifest(teamAgents: OrchestratorAgent[], projectName: string): string {
  const nonLeaders = teamAgents.filter((a) => !a.isPrimary)
  if (nonLeaders.length === 0) return ''

  const lines = nonLeaders.map((a) => {
    const cfg = getAgentConfig(a.agentId)
    const desc = typeof cfg?.systemPrompt === 'string'
      ? cfg.systemPrompt.split('\n')[0].slice(0, 120)
      : 'General purpose agent'
    return `- agent_id: "${a.agentId}", name: "${a.agentName}" (${a.agentIcon}): ${desc}`
  })

  return (
    `\n\n## Team Leadership — Project "${projectName}"\n` +
    `You are the lead agent for this project. You have access to the following specialists via the delegate_to_agent tool:\n` +
    lines.join('\n') +
    `\n\nGuidelines:\n` +
    `- Use delegate_to_agent to assign sub-tasks to the most appropriate specialist.\n` +
    `- You MUST call delegate_to_agent rather than describing what you would do — never narrate a delegation without calling the tool.\n` +
    `- After receiving all specialist results, synthesize them into one final answer for the user.\n` +
    `- Do NOT delegate the same task twice.\n` +
    `- If the task is trivial and no specialist adds value, you may answer directly without delegating.`
  )
}

/**
 * Stream the leader's final answer using the appropriate provider.
 * Routes to the correct streaming function based on provider.
 */
async function callLeaderStreaming(
  provider: ProviderName,
  credential: import('./credential-vault').ProviderCredentialInput | null,
  model: string,
  window: BrowserWindow | undefined,
  messages: ProviderMessage[],
  conversationId: string,
  generationOptions: { temperature: number; maxTokens: number; thinkingEffort?: string },
  onText: (chunk: string) => void,
): Promise<string> {
  if (!credential) {
    throw new Error(NO_PROVIDER_CONFIGURED_MESSAGE)
  }

  const onChunk = (chunk: string) => { onText(chunk); window?.webContents.send('chat:stream-response', chunk) }
  return streamProviderMessage(provider, credential, model, messages, conversationId, onChunk, generationOptions)
}

/**
 * Call a specialist agent using its configured provider, with one retry if no output was emitted.
 * Uses a per-step request ID to allow parallel specialist calls without request tracking collisions.
 * Thin wrapper over the shared runAgentTurn primitive (agent-turn-runner.ts), which also backs the
 * automated workflow executor's per-step agent calls.
 */
async function callSpecialist(
  agentId: string,
  projectId: string,
  fallbackModel: string,
  taskContent: string,
  stepId: string,
  window: BrowserWindow | undefined,
  conversationId: string,
  generationOptions: OrchestratorOptions['generationOptions'],
  runId: string,
  globalPrompt?: string,
): Promise<string> {
  const result = await runAgentTurn({
    agentId,
    projectId,
    conversationId,
    fallbackModel,
    taskContent: `${taskContent}\n\nYou have no access to tools, files, or shell commands in this delegated turn. Do not emit tool-call markup or claim to have executed commands. State when you cannot verify information.`,
    // Per-step request ID to avoid collision when multiple specialists run in parallel
    requestId: `${conversationId}:${stepId}`,
    generationOptions,
    globalPrompt,
    // Buffer until validated so a partial tool call is never presented as executed work.
    onChunk: () => {},
  })
  if (hasUnexecutedToolMarkup(result)) throw new Error(UNEXECUTED_TOOL_MESSAGE)
  updateDelegationNode(runId, stepId, { tail: result })
  window?.webContents.send('chat:team-step-stream', { stepId, chunk: result })
  return result
}

/**
 *
 * Returns the final response text and the list of delegation steps that occurred.
 * The final response is also streamed to the window via chat:stream-response events.
 */
export async function runOrchestration(
  opts: OrchestratorOptions,
  userContent: MessageContent,
  historyMessages: ProviderMessage[]
): Promise<{ finalContent: string; teamActivity: TeamActivityStep[] }> {
  const cancellation = createProviderCancellationGuard(opts.conversationId)
  try {
    return await runOrchestrationTurn(opts, userContent, historyMessages, () => {
      cancellation.assertActive()
      assertConversationStartsAllowed()
    })
  } finally {
    cancellation.dispose()
  }
}

async function runOrchestrationTurn(
  opts: OrchestratorOptions,
  userContent: MessageContent,
  historyMessages: ProviderMessage[],
  assertActive: () => void,
): Promise<{ finalContent: string; teamActivity: TeamActivityStep[] }> {
  assertActive()
  const {
    projectName,
    leaderAgentId,
    teamAgents,
    window,
    selectedModel,
    generationOptions,
    maxDelegationDepth = MAX_DELEGATION_DEPTH
  } = opts

  // Resolve the leader's provider and model
  const leaderModel = selectedModel !== 'default' ? selectedModel : DEFAULT_PROVIDER_MODEL
  const { provider: leaderProvider, model: resolvedLeaderModel } = getProviderForAgent(leaderModel)
  const leaderCredential = getProviderCredential(leaderProvider, {
    projectId: opts.projectId,
    agentId: leaderAgentId,
    conversationId: opts.conversationId,
  })

  const leaderCfg = getAgentConfig(leaderAgentId)
  const leaderSystemPrompt =
    opts.leaderInstructions ?? (typeof leaderCfg?.systemPrompt === 'string' ? leaderCfg.systemPrompt : undefined)

  const teamManifest = buildTeamManifest(teamAgents, projectName)

  const teamActivitySteps: TeamActivityStep[] = []
  const { runId, rootId } = createDelegationRun({
    conversationId: opts.conversationId,
    backend: 'nexy',
    label: 'Coordinator',
    detailsVisible: opts.showActivity !== false,
    onCancel: () => abortActiveStream(opts.conversationId),
  })

  let loopMessages: ProviderMessage[] = [
    {
      role: 'system' as const,
      content: (opts.globalPrompt ? `${opts.globalPrompt}\n\n` : '') + (leaderSystemPrompt
        ? `${leaderSystemPrompt}${teamManifest}`
        : `You are an AI programming assistant.${teamManifest}`)
    },
    ...historyMessages,
    { role: 'user' as const, content: userContent }
  ]

  let currentTask = loopMessages.at(-1)!
  const leaderTools = teamAgents.some((agent) => !agent.isPrimary) ? [DELEGATE_TOOL] : []
  const limit = resolveContextLimit({ backend: leaderProvider, model: resolvedLeaderModel, catalog: getCachedCatalog() })
  const initialOutput = resolveOutputBudget({ provider: leaderProvider, model: resolvedLeaderModel, setting: generationOptions.maxTokens, thinkingEffort: generationOptions.thinkingEffort, catalog: getCachedCatalog() })
  const capacity = toolLoopInputBudget({ contextWindow: initialOutput.contextWindow, maxOutputTokens: initialOutput.initialTokens })
  const text = typeof currentTask.content === 'string' ? currentTask.content
    : (currentTask.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n')
  const reduced = reduceOptionalContext(text, opts.contextComposition?.optional ?? [], estimateToolRequestTokens(loopMessages, leaderTools) - capacity)
  currentTask = { role: 'user', content: typeof currentTask.content === 'string' ? reduced.text
    : [{ type: 'text', text: reduced.text }, ...(currentTask.content ?? []).filter((part) => part.type !== 'text')] }
  loopMessages[loopMessages.length - 1] = currentTask
  const reportFor = (messages: ProviderMessage[], history: ProviderMessage[], outputReserve: number) => buildContextBudgetReport({
    backend: leaderProvider, model: resolvedLeaderModel, limit, outputReserve, messages, tools: leaderTools,
    history, composition: opts.contextComposition, reductions: reduced.reductions,
  })
  const checkReport = (report: ContextBudgetReport) => {
    opts.onBudgetReport?.(report)
    try { assertContextFits(report) } catch (error) { opts.onBudgetReport?.(report); throw error }
  }
  checkReport(reportFor([loopMessages[0], currentTask], [], 1))
  const outputBudget = resolveOutputBudget({ provider: leaderProvider, model: resolvedLeaderModel,
    setting: generationOptions.maxTokens, thinkingEffort: generationOptions.thinkingEffort, catalog: getCachedCatalog(),
    minimumInputTokens: estimateToolRequestTokens([loopMessages[0], currentTask], leaderTools) })
  const leaderGeneration = { ...generationOptions, maxTokens: outputBudget.initialTokens }
  const requestBudget = () => toolLoopInputBudget({ contextWindow: outputBudget.contextWindow, maxOutputTokens: leaderGeneration.maxTokens })
  let visibleText = false
  const recovery = new OutputBudgetRecovery({
    budget: outputBudget, provider: leaderProvider, model: resolvedLeaderModel,
    hasVisibleText: () => visibleText, assertActive,
    onRetry: (tokens) => {
      leaderGeneration.maxTokens = tokens
      window?.webContents.send('chat:activity-global', { label: `Automatic increased the output budget to ${tokens.toLocaleString('en-US')} tokens; retrying.` })
    },
  })
  const generateSummary = async (prompt: string) => {
    if (!leaderCredential) throw new Error(NO_PROVIDER_CONFIGURED_MESSAGE)
    return streamProviderMessage(leaderProvider, leaderCredential, resolvedLeaderModel,
      [{ role: 'user', content: prompt }], `${opts.conversationId}:summary`, () => {}, { temperature: 0, maxTokens: 2048 })
  }
  if (opts.prepareHistory) {
    const available = requestBudget() - estimateToolRequestTokens([loopMessages[0], currentTask], leaderTools)
    const history = await opts.prepareHistory(available, generateSummary)
    loopMessages = [loopMessages[0], ...history, currentTask]
  }
  checkReport(reportFor(loopMessages, loopMessages.slice(1, -1), outputBudget.initialTokens))
  const captured: ProviderMessage[] = []
  const append = (message: ProviderMessage) => {
    loopMessages.push(message)
    captured.push(structuredClone(message))
    opts.onHistory?.(captured)
  }

  const memberIds = new Set(teamAgents.filter((a) => !a.isPrimary).map((a) => a.agentId))

  // Only OpenAI and Anthropic reliably support tool_choice='required'; other providers
  // (OpenRouter, Groq, Mistral, etc.) may reject it — use 'auto' for them instead.
  const supportsRequiredToolChoice = leaderProvider === 'openai' || leaderProvider === 'anthropic'

  for (let depth = 0; depth < maxDelegationDepth; depth++) {
    // On the first pass, nudge the model to call the delegate tool if specialists exist.
    // Subsequent passes use 'auto' so the model can finalise without forcing another delegation.
    const toolChoice = (depth === 0 && memberIds.size > 0 && supportsRequiredToolChoice) ? 'required' : 'auto'
    assertActive()
    loopMessages = await compactToolLoopContext(loopMessages, leaderTools, requestBudget(), currentTask, generateSummary)
    const result: ProviderNonStreamResult = await recovery.run(loopMessages, leaderTools, (messages) => sendProviderWithTools(
      leaderProvider,
      leaderCredential,
      resolvedLeaderModel,
      messages.slice(),
      leaderTools,
      toolChoice,
      { ...leaderGeneration, conversationId: opts.conversationId },
    ), (messages) => {
      loopMessages = messages
      checkReport(reportFor(messages, messages.slice(1, -1), leaderGeneration.maxTokens))
    }, currentTask)
    assertActive()

    // No tool calls — leader produced final answer; stream it character by character
    if (result.toolCalls.length === 0) {
      const finalContent = result.content ?? ''
      append({ role: 'assistant', content: finalContent, ...(result.reasoningContent !== undefined ? { reasoning_content: result.reasoningContent } : {}) })
      for (const char of finalContent) {
        window?.webContents.send('chat:stream-response', char)
      }
      window?.webContents.send('chat:stream-response', null)
      updateDelegationNode(runId, rootId, { status: 'done' })
      return { finalContent, teamActivity: teamActivitySteps }
    }

    // Validate and categorise tool calls into valid delegations and error results
    const validCalls: typeof result.toolCalls = []
    const errorResults: Array<{ id: string; error: string }> = []

    for (const call of result.toolCalls) {
      const args = call.arguments as Record<string, unknown>
      const agentId = typeof args.agent_id === 'string' ? args.agent_id : null
      const task = typeof args.task === 'string' && args.task.trim() ? args.task : null

      if (call.name !== 'delegate_to_agent' || !agentId || !task) {
        errorResults.push({ id: call.id, error: 'Invalid tool call: missing or malformed agent_id/task.' })
        continue
      }
      if (!memberIds.has(agentId)) {
        const known = teamAgents.find((a) => a.agentId === agentId)
        errorResults.push({
          id: call.id,
          error: known
            ? `Error: Cannot delegate to the primary leader agent "${agentId}".`
            : `Error: Unknown agent_id "${agentId}". Please choose from the listed team members.`
        })
        continue
      }
      validCalls.push(call)
    }

    // Append ONE assistant message with ALL tool calls (preserving original order),
    // then one tool result per call in the same order
    append({
      role: 'assistant' as const,
      content: result.content ?? null,
      ...(result.reasoningContent !== undefined ? { reasoning_content: result.reasoningContent } : {}),
      tool_calls: result.toolCalls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: JSON.stringify(call.arguments) }
      }))
    })
    for (const failure of errorResults) append({ role: 'tool', tool_call_id: failure.id, content: failure.error })
    // Run all valid specialist calls concurrently
    await Promise.all(validCalls.map(async (call) => {
      const { agent_id: targetAgentId, task, context } = call.arguments as {
        agent_id: string; task: string; context?: string
      }
      const targetAgent = teamAgents.find((a) => a.agentId === targetAgentId)!
      const stepId = randomUUID()
      const step: TeamActivityStep = {
        stepId,
        agentId: targetAgentId,
        agentName: targetAgent.agentName,
        agentIcon: targetAgent.agentIcon,
        task: String(task).slice(0, 500),
        status: 'delegating'
      }
      teamActivitySteps.push(step)
      addDelegationNode(runId, {
        id: stepId,
        parentId: rootId,
        label: targetAgent.agentName,
        task: step.task,
        backend: 'nexy',
        capabilities: { canCancel: true, canSteer: false, canViewTail: true },
        status: 'running',
        onCancel: () => abortActiveStream(`${opts.conversationId}:${stepId}`),
      })
      if (opts.showActivity !== false) {
        window?.webContents.send('chat:team-activity', { ...step })
        broadcastToMobile({ event: 'chat:team-activity', data: { conversationId: opts.conversationId, ...step } })
      }
      const activityId = `orchestration:${stepId}`
      startActivity({
        id: activityId,
        kind: 'orchestration',
        label: opts.showActivity !== false ? `Delegating to ${targetAgent.agentName}…` : 'Delegated work in progress…',
        conversationId: opts.conversationId,
      })

      const taskContent = context ? `${task}\n\nContext:\n${context}` : task
      const delegateStart = Date.now()
      let specialistResult: string
      try {
        specialistResult = await callSpecialist(
          targetAgentId, opts.projectId, resolvedLeaderModel, taskContent, stepId, window, opts.conversationId, generationOptions, runId, opts.globalPrompt
        )
        step.status = isDelegationNodeCancelRequested(runId, stepId) ? 'cancelled' : 'done'
        step.result = specialistResult
      } catch (err) {
        const cancelled = isDelegationNodeCancelRequested(runId, stepId)
        specialistResult = cancelled ? 'Cancelled by operator; continue using the remaining specialist results.' : `Specialist agent error: ${(err as Error).message}`
        step.status = cancelled ? 'cancelled' : 'error'
        step.result = specialistResult
      }
      endActivity(activityId)
      step.durationMs = Date.now() - delegateStart
      updateDelegationNode(runId, stepId, {
        status: step.status === 'done' ? 'done' : step.status === 'cancelled' ? 'cancelled' : 'failed',
        detail: step.result,
      })
      if (opts.showActivity !== false) {
        window?.webContents.send('chat:team-activity', { ...step })
        broadcastToMobile({ event: 'chat:team-activity', data: { conversationId: opts.conversationId, ...step } })
      }
      append({ role: 'tool', tool_call_id: call.id, content: specialistResult })
      recovery.recordToolCompletion()
      return { call, result: specialistResult }
    }))

  }

  // Depth cap reached — stream a final answer from the leader using its configured provider
  const finalMessages = await compactToolLoopContext([
    ...loopMessages,
    { role: 'user' as const, content: 'You have reached the maximum delegation depth. Please provide your final answer now based on all gathered information.' },
  ], [], requestBudget(), currentTask, generateSummary)
  const finalResult = await recovery.run(finalMessages, [], (messages) => callLeaderStreaming(
    leaderProvider,
    leaderCredential,
    resolvedLeaderModel,
    window,
    messages,
    opts.conversationId,
    leaderGeneration,
    (chunk) => { if (chunk.trim()) visibleText = true },
  ), undefined, currentTask)
  append({ role: 'assistant', content: finalResult })
  window?.webContents.send('chat:stream-response', null)
  updateDelegationNode(runId, rootId, { status: 'done' })
  return { finalContent: finalResult, teamActivity: teamActivitySteps }
}
