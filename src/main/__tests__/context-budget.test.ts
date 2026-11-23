import { describe, expect, it } from 'vitest'
import { resolveContextLimit, contextInputBudget, parseContextBudgetReport } from '../../shared/context-budget'
import { assertContextFits, buildContextBudgetReport, contextBackendError, reduceOptionalContext } from '../context-budget'
import { resolveOutputBudget } from '../output-budget'
import { toolLoopInputBudget, trimToolLoopContext } from '../tool-loop-context'
import type { ProviderMessage } from '../provider-core-types'
import type { ToolDefinition } from '../provider-types'

describe('request context budgets', () => {
  it.each(['opus', 'sonnet', 'haiku', 'default', ''])('recognizes Claude CLI selection %s without imposing a speculative hard limit', (model) => {
    const limit = resolveContextLimit({ backend: 'claude-cli', model })
    expect(limit).toMatchObject({ tokens: 200000, source: 'documented-default', confidence: 'conservative' })
    expect(contextInputBudget(limit, 8192, true)).toBe(Infinity)
    expect(resolveContextLimit({ backend: 'custom', model }).tokens).toBeNull()
  })

  it('prefers matching metadata and configuration without borrowing another provider limit', () => {
    const catalog = [
      { id: 'shared', provider: 'custom', vendor: 'Custom', name: 'Custom', capabilities: [], contextWindow: 8192 },
      { id: 'shared', provider: 'other', vendor: 'Other', name: 'Other', capabilities: [], contextWindow: 1000000 },
    ]
    expect(resolveContextLimit({ backend: 'custom', model: 'shared', catalog, configuredTokens: 4000 })).toEqual({ tokens: 8192, confidence: 'high', source: 'metadata' })
    expect(resolveContextLimit({ backend: 'hermes-cli', model: 'shared', catalog, configuredTokens: 6000 }).tokens).toBe(6000)
    expect(resolveContextLimit({ backend: 'hermes-cli', model: 'shared', catalog }).tokens).toBeNull()
    expect(resolveContextLimit({ backend: 'codex-cli', model: 'shared', catalog, metadataTokens: 16000 }).tokens).toBe(16000)
  })

  it('allows unknown requests and tool continuations larger than the old fallback', () => {
    const messages: ProviderMessage[] = [{ role: 'user', content: 'Required input '.repeat(20000) }]
    const budget = resolveOutputBudget({ provider: 'custom', model: 'unknown', minimumInputTokens: 100000 })
    const report = buildContextBudgetReport({ backend: 'custom', model: 'unknown', limit: resolveContextLimit({ backend: 'custom', model: 'unknown' }),
      messages, tools: [], outputReserve: budget.initialTokens })
    expect(report.limit.tokens).toBeNull()
    expect(report.remainingTokens).toBeNull()
    expect(() => assertContextFits(report)).not.toThrow()
    expect(trimToolLoopContext(messages, [], toolLoopInputBudget({ contextWindow: budget.contextWindow }), messages[0])).toBe(messages)
  })

  it('reduces lowest-ranked optional context first and retains required text byte-for-byte', () => {
    const optional = [{ text: 'Low relevance', label: 'Low wiki', rank: 1 }, { text: 'High relevance', label: 'High wiki', rank: 3 }]
    const reduced = reduceOptionalContext('High relevance\n\nLow relevance\n\nRequired exact 1234', optional, 1)
    expect(reduced).toEqual({ text: 'High relevance\n\nRequired exact 1234', reductions: ['Low wiki'] })
    expect(reduceOptionalContext(reduced.text, optional, 1000).text).toBe('Required exact 1234')
    expect(reduceOptionalContext('Low relevance\n\nUser quoted: Low relevance', optional, 1).text).toBe('User quoted: Low relevance')
  })

  it('counts images and actual schemas once and provides an additive category breakdown', () => {
    const history: ProviderMessage[] = [{ role: 'user', content: 'Earlier task' }, { role: 'assistant', content: 'Earlier result' }]
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'lookup', description: 'Definition '.repeat(3000), parameters: { type: 'object' } } }]
    const report = buildContextBudgetReport({ backend: 'anthropic', model: 'claude-sonnet-4',
      limit: resolveContextLimit({ backend: 'anthropic', model: 'claude-sonnet-4' }), outputReserve: 4096,
      history, tools, composition: { userContent: 'Task', submittedContent: 'Attachment\nTask', projectOrientation: 'Roots', optional: [{ text: 'Wiki', label: 'Wiki', rank: 1 }] },
      messages: [{ role: 'system', content: 'Rules' }, ...history, { role: 'user', content: [{ type: 'text', text: 'Wiki\nRoots\nAttachment\nTask' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(200000) } }] }],
    })
    expect(report.categories.images).toBe(1000)
    expect(report.categories.toolDefinitions).toBeGreaterThan(8000)
    expect(report.inputTokens).toBe(Object.values(report.categories).reduce((sum, value) => sum + value, 0))
    expect(report.inputTokens).toBeLessThan(15000)
    expect(parseContextBudgetReport(JSON.parse(JSON.stringify(report)))).toEqual(report)
    expect(parseContextBudgetReport({ version: 1, categories: {} })).toBeNull()
  })

  it('rejects reliably known required overflow with actionable contributors and a reusable report', () => {
    const report = buildContextBudgetReport({ backend: 'custom', model: 'tiny',
      limit: resolveContextLimit({ backend: 'custom', model: 'tiny', metadataTokens: 4096 }),
      messages: [{ role: 'user', content: 'Attachment'.repeat(4000) }], tools: [], outputReserve: 512 })
    expect(() => assertContextFits(report)).toThrow(/Your message and conversation are saved/)
    expect(report.status).toBe('rejected')
    expect(contextBackendError(new Error('context length exceeded'), report)).toHaveProperty('name', 'ContextSizeError')
    report.status = 'ready'
    const error = contextBackendError(new Error('context length exceeded'), report)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('Review a smaller context')
    expect(report.status).toBe('backend-error')
  })
})
