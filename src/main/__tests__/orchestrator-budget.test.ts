import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderMessage } from '../provider-core-types'
import type { OrchestratorOptions } from '../orchestrator'

const { request, bodies, timeouts, configs } = vi.hoisted(() => ({
  request: vi.fn(), bodies: [] as Record<string, unknown>[], timeouts: [] as number[],
  configs: new Map<string, Record<string, unknown>>(),
}))
vi.mock('https', () => ({ default: { request } }))
vi.mock('../debug-mode', () => ({ debugLog: vi.fn() }))
vi.mock('../credential-vault', () => ({ resolveProviderCredentialInput: (key: string) => key }))
vi.mock('../emergency-stop', () => ({ assertConversationStartsAllowed: vi.fn() }))
vi.mock('../model-catalog', () => ({ getCachedCatalog: () => [] }))
vi.mock('../agents', () => ({ getAgentConfig: (id: string) => configs.get(id) ?? { systemPrompt: 'Analyze the report.' } }))
vi.mock('../ws-server', () => ({ broadcastToMobile: vi.fn() }))
vi.mock('../provider-secrets', () => ({ getAzureEndpoint: () => null }))
vi.mock('../activity-tracker', () => ({ startActivity: vi.fn(), endActivity: vi.fn() }))
vi.mock('../provider-registry', () => ({
  OPENAI_COMPATIBLE_PROVIDERS: ['deepseek'], PROVIDERS: [{ name: 'deepseek', baseUrl: 'https://api.deepseek.com' }],
}))
vi.mock('../providers', async () => {
  const openai = await import('../providers/openai-provider')
  return {
    DEFAULT_PROVIDER_MODEL: 'deepseek-flash', NO_PROVIDER_CONFIGURED_MESSAGE: 'No credential',
    getProviderForAgent: (model: string) => ({ provider: 'deepseek', model: model.replace(/^deepseek:/, '') }),
    getProviderCredential: () => 'test-credential',
    sendProviderWithTools: (await import('../provider-tools')).sendProviderWithTools,
    streamProviderMessage: (_provider: string, key: string, model: string, messages: ProviderMessage[], id: string, chunk: (text: string) => void, options: object) =>
      openai.sendOpenAIMessage(id, key, model, messages, chunk, options, 'https://api.deepseek.com'),
  }
})

import { runOrchestration } from '../orchestrator'
import { runAgentTurn } from '../agent-turn-runner'
import { abortActiveStream, activeStreamingRequests } from '../provider-stream-state'

const call = (id: string) => ({ id, type: 'function', function: { name: 'delegate_to_agent', arguments: JSON.stringify({ agent_id: 'specialist', task: 'Review failures' }) } })

function respond(options: { text?: string; finish?: string; calls?: ReturnType<typeof call>[]; stop?: boolean }) {
  request.mockImplementationOnce((_opts: unknown, callback: (res: EventEmitter) => void) => {
    let body: Record<string, unknown>
    const req = Object.assign(new EventEmitter(), {
      write: (value: string) => { body = JSON.parse(value); bodies.push(body) },
      setTimeout: (ms: number) => { timeouts.push(ms) },
      destroy: vi.fn(),
      end: () => {
        const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: { 'content-type': body.stream ? 'text/event-stream' : 'application/json' } })
        callback(res)
        if (options.stop) abortActiveStream('coordinator-test')
        const finish_reason = options.finish ?? (options.calls?.length ? 'tool_calls' : 'stop')
        if (body.stream) {
          if (options.text) res.emit('data', `data: ${JSON.stringify({ choices: [{ delta: { content: options.text } }] })}\n\n`)
          res.emit('data', `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason }] })}\n\ndata: [DONE]\n\n`)
        } else {
          res.emit('data', JSON.stringify({ choices: [{ message: { content: options.text ?? null, reasoning_content: 'Reasoning', tool_calls: options.calls }, finish_reason }] }))
        }
        res.emit('end')
      },
    })
    return req
  })
}

function opts(overrides: Partial<OrchestratorOptions> = {}): OrchestratorOptions {
  return {
    projectId: 'project', projectName: 'BIOS', leaderAgentId: 'leader', conversationId: 'coordinator-test',
    teamAgents: [
      { agentId: 'leader', agentName: 'Leader', agentIcon: 'L', isPrimary: true, sortOrder: 0 },
      { agentId: 'specialist', agentName: 'Specialist', agentIcon: 'S', isPrimary: false, sortOrder: 1 },
    ],
    selectedModel: 'deepseek:deepseek-v4-pro', generationOptions: { temperature: 0.7, maxTokens: 'auto' },
    ...overrides,
  }
}

beforeEach(() => {
  request.mockReset()
  bodies.length = 0
  timeouts.length = 0
  configs.clear()
})

describe('coordinator output budgets through real provider requests', () => {
  it.each(['deepseek-v4-pro', 'deepseek-flash'])('recovers a reasoning-only cutoff for %s with the attachment intact', async (model) => {
    respond({ finish: 'length', calls: [call('rejected')] })
    respond({ text: 'Failure triage completed.' })
    const report = `Triage this report:\n<testsuites>${'x'.repeat(178_800)}</testsuites>`
    const result = await runOrchestration(opts({ selectedModel: `deepseek:${model}` }), report, [])
    expect(result.finalContent).toBe('Failure triage completed.')
    expect(result.teamActivity).toEqual([])
    expect(bodies.map((body) => body.max_tokens)).toEqual([65_536, 131_072])
    expect(bodies[1].messages).toEqual(bodies[0].messages)
    expect(bodies[0].messages).toContainEqual({ role: 'user', content: report })
    expect(bodies[0]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
    expect(timeouts).toEqual([600_000, 600_000])
    expect(activeStreamingRequests.has('coordinator-test')).toBe(false)
  })

  it('preserves a manual limit and reports why it cannot recover', async () => {
    respond({ finish: 'length' })
    await expect(runOrchestration(opts({ generationOptions: { temperature: 0.7, maxTokens: 4096 } }), 'Triage', []))
      .rejects.toThrow('manual output limit')
    expect(bodies.map((body) => body.max_tokens)).toEqual([4096])
  })

  it.each([['disabled', 8192], ['low', 65536], ['max', 131072]] as const)('forwards thinking effort %s', async (thinkingEffort, tokens) => {
    respond({ text: 'Done' })
    await runOrchestration(opts({ generationOptions: { temperature: 0.7, thinkingEffort } }), 'Triage', [])
    expect(bodies[0].max_tokens).toBe(tokens)
    expect(bodies[0].thinking).toEqual({ type: thinkingEffort === 'disabled' ? 'disabled' : 'enabled' })
    if (thinkingEffort !== 'disabled') expect(bodies[0].reasoning_effort).toBe(thinkingEffort)
  })

  it('recovers after delegation without running the completed specialist again', async () => {
    respond({ calls: [call('delegate')] })
    respond({ text: 'Specialist findings' })
    respond({ finish: 'length', calls: [call('never-execute')] })
    respond({ text: 'Final triage' })
    const onHistory = vi.fn()
    const result = await runOrchestration(opts({ onHistory }), 'Triage', [])
    expect(result.finalContent).toBe('Final triage')
    expect(result.teamActivity).toHaveLength(1)
    expect(result.teamActivity[0].status).toBe('done')
    expect(bodies.map((body) => body.max_tokens)).toEqual([65536, 65536, 65536, 131072])
    expect(bodies[2].messages).toEqual(bodies[3].messages)
    expect(JSON.stringify(onHistory.mock.calls.at(-1))).not.toContain('never-execute')
  })

  it('does not retry after Stop between requests', async () => {
    respond({ finish: 'length', stop: true })
    await expect(runOrchestration(opts(), 'Triage', [])).rejects.toThrow('cancelled')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('uses recovery for the depth-cap final answer', async () => {
    respond({ finish: 'length' })
    respond({ text: 'Final triage' })
    const result = await runOrchestration(opts({ maxDelegationDepth: 0 }), 'Triage', [])
    expect(result.finalContent).toBe('Final triage')
    expect(bodies.map((body) => body.max_tokens)).toEqual([65536, 131072])
  })
})

describe('specialist output recovery', () => {
  it('resolves the specialist model and effort before selecting its budget', async () => {
    configs.set('specialist', { model: 'deepseek:deepseek-flash', thinkingEffort: 'max' })
    respond({ finish: 'length' })
    respond({ text: 'Specialist findings' })
    expect(await runAgentTurn({
      agentId: 'specialist', fallbackModel: 'deepseek-v4-pro', requestId: 'coordinator-test:specialist',
      generationOptions: { temperature: 0.7, maxTokens: 'auto' }, taskContent: 'Triage', onChunk: vi.fn(),
    })).toBe('Specialist findings')
    expect(bodies.map((body) => body.max_tokens)).toEqual([131072, 262144])
    expect(bodies[0].model).toBe('deepseek-flash')
    expect(bodies[0].reasoning_effort).toBe('max')
  })
})
