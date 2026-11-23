import { ContextSizeError, recognizeContextSizeError, prepareCodexSubmission, countCharacters, CODEX_MAX_INPUT_CHARACTERS } from '../shared/context-budget'
import { continuationText } from '../shared/conversation-continuity'
import { estimateInputTokens, estimateTextTokens } from '../shared/token-estimate'
import { contextInputBudget, type ContextBudgetReport, type ContextLimit } from '../shared/context-budget'
import type { ProviderMessage } from './provider-core-types'
import type { ToolDefinition } from './provider-types'

export interface OptionalContext { text: string; label: string; rank: number }
export interface ContextComposition {
  userContent: string
  submittedContent: string
  projectOrientation: string
  optional: OptionalContext[]
}

/** Remove whole lowest-ranked automatic entries; explicit user/configured input stays intact. */
export function reduceOptionalContext(text: string, optional: OptionalContext[], excessTokens: number): { text: string; reductions: string[] } {
  const reductions: string[] = []
  for (const entry of [...optional].sort((a, b) => a.rank - b.rank)) {
    if (excessTokens <= 0) break
    if (!text.includes(entry.text)) continue
    text = text.includes(`${entry.text}\n\n`) ? text.replace(`${entry.text}\n\n`, '') : text.replace(entry.text, '')
    excessTokens -= estimateTextTokens(entry.text + '\n\n')
    reductions.push(entry.label)
  }
  return { text, reductions }
}

function imageTokens(value: unknown): number {
  let tokens = 0
  JSON.stringify(value, (_key, item) => {
    if (typeof item === 'string' && item.startsWith('data:image/')) { tokens += 1000; return '[image]' }
    return item
  })
  return tokens
}

export function buildContextBudgetReport(options: {
  backend: string; model: string; profile?: string; limit: ContextLimit; outputReserve: number
  messages: ProviderMessage[]; tools: ToolDefinition[]; history?: ProviderMessage[]
  composition?: ContextComposition; reductions?: string[]; status?: ContextBudgetReport['status']
}): ContextBudgetReport {
  const cliOverhead = options.backend.endsWith('-cli')
  const inputTokens = estimateInputTokens(options.messages) + estimateInputTokens(options.tools)
  const composition = options.composition
  const lastUser = [...options.messages].reverse().find((m) => m.role === 'user')
  const currentText = typeof lastUser?.content === 'string' ? lastUser.content
    : lastUser?.content?.filter((part) => part.type === 'text').map((part) => part.text).join('\n') ?? ''
  const categories: ContextBudgetReport['categories'] = {
    userContent: estimateTextTokens(composition?.userContent ?? currentText),
    attachments: composition ? Math.max(0, estimateTextTokens(composition.submittedContent) - estimateTextTokens(composition.userContent)) : 0,
    projectOrientation: composition && currentText.includes(composition.projectOrientation) ? estimateTextTokens(composition.projectOrientation) : 0,
    retrievedContext: composition?.optional.filter((item) => currentText.includes(item.text)).reduce((sum, item) => sum + estimateTextTokens(item.text), 0) ?? 0,
    history: Math.max(0, cliOverhead ? estimateTextTokens(continuationText(options.history ?? [])) : estimateInputTokens(options.history ?? []) - imageTokens(options.history ?? [])),
    images: imageTokens(options.messages), toolDefinitions: estimateInputTokens(options.tools), instructions: 0,
  }
  // Rounding and provider-neutral message framing are attributed to instructions.
  categories.instructions = Math.max(0, inputTokens - Object.values(categories).reduce((sum, value) => sum + value, 0))
  const headroom = options.limit.tokens === null ? 512 : Math.ceil(options.limit.tokens * 0.1) + 512
  return {
    version: 1, backend: options.backend, model: options.model || 'default', profile: options.profile,
    submissionSize: options.backend === 'codex-cli' ? (() => {
      const text = prepareCodexSubmission(currentText, options.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'))
      return { characters: countCharacters(text), utf8Bytes: Buffer.byteLength(text, 'utf8'), maxCharacters: CODEX_MAX_INPUT_CHARACTERS }
    })() : undefined,
    limit: options.limit, quality: 'estimate', categories, inputTokens, outputReserve: options.outputReserve, headroom,
    remainingTokens: options.limit.tokens === null ? null : options.limit.tokens - inputTokens - options.outputReserve - headroom,
    reductions: options.reductions ?? [], cliOverhead, status: options.status ?? 'ready',
  }
}

export function assertContextFits(report: ContextBudgetReport): void {
  const capacity = contextInputBudget(report.limit, report.outputReserve, report.cliOverhead)
  const size = report.submissionSize
  const characterOverflow = size?.maxCharacters != null && size.characters > size.maxCharacters
  if (!characterOverflow && report.inputTokens <= capacity) return
  report.status = 'rejected'
  report.failure = { backend: report.backend, limitType: characterOverflow ? 'characters' : 'tokens',
    actual: characterOverflow ? size!.characters : report.inputTokens, maximum: characterOverflow ? size!.maxCharacters! : capacity,
    actions: ['review', 'edit', 'new-chat', 'details'] }
  throw new ContextSizeError(report.failure)
}

export function contextBackendError(error: unknown, report?: ContextBudgetReport): Error | unknown {
  const recognized = recognizeContextSizeError(error, report?.backend ?? 'backend')
  if (!recognized) return error
  if (report && report.status !== 'rejected') { report.status = 'backend-error'; report.failure = recognized.failure }
  return recognized
}
