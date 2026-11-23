import type { CatalogModel } from './types'

export interface ContextLimit {
  tokens: number | null
  source: 'metadata' | 'configuration' | 'documented-default' | 'unknown'
  confidence: 'high' | 'conservative' | 'unknown'
}

export interface ContextBudgetReport {
  version: 1
  backend: string
  model: string
  profile?: string
  limit: ContextLimit
  quality: 'estimate' | 'provider'
  categories: Record<'userContent' | 'attachments' | 'instructions' | 'projectOrientation' | 'retrievedContext' | 'history' | 'images' | 'toolDefinitions', number>
  inputTokens: number
  submissionSize?: { characters: number; utf8Bytes: number; maxCharacters: number | null }
  failure?: ContextSizeFailure
  outputReserve: number
  headroom: number
  remainingTokens: number | null
  reductions: string[]
  cliOverhead: boolean
  status: 'preparing' | 'ready' | 'rejected' | 'backend-error'
}

const positive = (value: number | undefined): value is number => Number.isSafeInteger(value) && value! > 0

/** A limit from another provider/profile must never govern this request. */
export function resolveContextLimit(options: {
  backend: string; model: string; catalog?: CatalogModel[]; metadataTokens?: number; configuredTokens?: number
}): ContextLimit {
  const { backend, model } = options
  const entry = options.catalog?.find((item) => item.id === model &&
    (item.provider === backend || (!item.provider && item.vendor?.toLowerCase() === backend)))
  const metadata = positive(options.metadataTokens) ? options.metadataTokens : entry?.contextWindow
  if (positive(metadata)) return { tokens: metadata, source: 'metadata', confidence: 'high' }
  if (positive(options.configuredTokens)) return { tokens: options.configuredTokens, source: 'configuration', confidence: 'high' }
  const id = model.toLowerCase()
  // CLI aliases/default selection can move between releases. This is an orientation
  // estimate, not sufficient evidence to reject a CLI-managed request locally.
  if ((backend === 'claude-cli' && /^(?:|default|opus|sonnet|haiku)(?:\[1m\])?$/.test(id)) ||
      ((backend === 'claude-cli' || backend === 'anthropic') && id.startsWith('claude-'))) {
    return { tokens: id.endsWith('[1m]') ? 1_000_000 : 200_000, source: 'documented-default', confidence: 'conservative' }
  }
  const tokens = backend === 'deepseek' && /^deepseek-(?:flash|v4)/.test(id) ? 1_000_000
    : backend === 'deepseek' && /^deepseek-(?:chat|reasoner)$/.test(id) ? 128_000
    : (backend === 'openai' || backend === 'azure') && /^gpt-4(?:o(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?|-turbo(?:-\d{4}-\d{2}-\d{2})?)$/.test(id) ? 128_000
    : (backend === 'openai' || backend === 'azure') && id === 'gpt-4' ? 8_192
    : (backend === 'openai' || backend === 'azure') && id === 'gpt-4-32k' ? 32_768 : null
  return tokens ? { tokens, source: 'documented-default', confidence: 'conservative' }
    : { tokens: null, source: 'unknown', confidence: 'unknown' }
}

/** Unknown capacity must not invent a hard limit or cause destructive compaction. */
export function contextInputBudget(limit: ContextLimit, outputReserve: number, cli = false): number {
  if (limit.tokens === null || (cli && limit.confidence !== 'high')) return Infinity
  return Math.max(0, Math.floor(limit.tokens * 0.9) - outputReserve - 512)
}

export const CONTEXT_CATEGORY_LABELS: Record<keyof ContextBudgetReport['categories'], string> = {
  userContent: 'User content and references', attachments: 'Attachments', instructions: 'Instructions and framing',
  projectOrientation: 'Project orientation', retrievedContext: 'Retrieved context', history: 'History',
  images: 'Images', toolDefinitions: 'Tool definitions',
}

/** Snapshots may have been written by older clients or imported from JSON. */
export function parseContextBudgetReport(value: unknown): ContextBudgetReport | null {
  if (!value || typeof value !== 'object') return null
  const report = value as ContextBudgetReport
  if (report.version !== 1 || typeof report.backend !== 'string' || typeof report.model !== 'string' ||
      !report.limit || !report.categories || !Array.isArray(report.reductions) ||
      !report.reductions.every((item) => typeof item === 'string') ||
      !(report.limit.tokens === null || Number.isFinite(report.limit.tokens)) ||
      typeof report.limit.source !== 'string' || typeof report.limit.confidence !== 'string' ||
      typeof report.status !== 'string' || typeof report.quality !== 'string' || typeof report.cliOverhead !== 'boolean' ||
      !(report.remainingTokens === null || Number.isFinite(report.remainingTokens)) ||
      !Number.isFinite(report.inputTokens) || !Number.isFinite(report.outputReserve) || !Number.isFinite(report.headroom) ||
      !Object.keys(CONTEXT_CATEGORY_LABELS).every((key) => Number.isFinite(report.categories[key as keyof typeof report.categories]))) return null
  if (report.submissionSize && (!Number.isSafeInteger(report.submissionSize.characters) || report.submissionSize.characters < 0 ||
      !Number.isSafeInteger(report.submissionSize.utf8Bytes) || report.submissionSize.utf8Bytes < 0 ||
      !(report.submissionSize.maxCharacters === null || Number.isSafeInteger(report.submissionSize.maxCharacters) && report.submissionSize.maxCharacters > 0))) return null
  if (report.failure && (typeof report.failure.backend !== 'string' || !['tokens', 'characters'].includes(report.failure.limitType) ||
      !Number.isFinite(report.failure.actual) || !Number.isFinite(report.failure.maximum) || !Array.isArray(report.failure.actions) ||
      report.failure.diagnostics !== undefined && typeof report.failure.diagnostics !== 'string')) return null
  return report
}

export interface ContextSizeFailure {
  backend: string
  limitType: 'characters' | 'tokens'
  actual: number
  maximum: number
  actions: ('review' | 'edit' | 'new-chat' | 'details')[]
  diagnostics?: string
}

export const CODEX_MAX_INPUT_CHARACTERS = 1_048_576

/** Rust's str::chars counts Unicode scalar values, not UTF-16 code units or UTF-8 bytes. */
export function countCharacters(text: string): number {
  let count = 0
  for (const character of text) count += character.length > 0 ? 1 : 0
  return count
}

/** Used unchanged by Codex exec and app-server Plan mode. */
export function prepareCodexSubmission(content: string, systemPrompt?: string): string {
  return systemPrompt ? `[System]: ${systemPrompt}\n\n${content}` : content
}

export class ContextSizeError extends Error {
  readonly failure: ContextSizeFailure
  constructor(failure: ContextSizeFailure) {
    super(`This request is too large for ${failure.backend === 'codex-cli' ? 'Codex' : failure.backend}. Your message and conversation are saved. Review a smaller context to continue.`)
    this.name = 'ContextSizeError'
    this.failure = failure
  }
}

export function assertCodexSubmission(text: string): void {
  const actual = countCharacters(text)
  if (actual > CODEX_MAX_INPUT_CHARACTERS) throw new ContextSizeError({ backend: 'codex-cli', limitType: 'characters', actual,
    maximum: CODEX_MAX_INPUT_CHARACTERS, actions: ['review', 'edit', 'new-chat', 'details'] })
}

export function recognizeContextSizeError(error: unknown, backend: string): ContextSizeError | null {
  if (error instanceof ContextSizeError) return error
  const diagnostics = error instanceof Error ? error.message : String(error)
  const namedBackend = /^This request is too large for (.+?)\./.exec(diagnostics)?.[1]
  if (namedBackend && backend === 'backend') backend = namedBackend === 'Codex' ? 'codex-cli' : namedBackend
  if (!/This request is too large for |input_too_large|Input exceeds the maximum length|context.{0,30}(?:window|length|limit|exceed|large)|too many (?:input )?tokens|prompt.{0,20}too long/i.test(diagnostics)) return null
  const actual = /actual_chars["'\s:]+(\d+)/.exec(diagnostics)?.[1]
  const maximum = /max_chars["'\s:]+(\d+)/.exec(diagnostics)?.[1] ?? /maximum length of (\d+)/.exec(diagnostics)?.[1]
  return new ContextSizeError({ backend, limitType: /input_too_large|maximum length/.test(diagnostics) ? 'characters' : 'tokens',
    actual: Number(actual ?? 0), maximum: Number(maximum ?? 0), actions: ['review', 'edit', 'new-chat', 'details'], diagnostics })
}
