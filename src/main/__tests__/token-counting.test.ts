import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ request: vi.fn(), abort: vi.fn() }))
vi.mock('../http-client', () => ({ httpsRequestUrl: state.request, providerHttpError: (label: string, status: number) => new Error(`${label} ${status}`) }))
vi.mock('../provider-stream-state', () => ({ abortActiveStream: state.abort }))

import { countProviderInputTokens, type CountOptions } from '../token-counting'

const tool = { type: 'function' as const, function: { name: 'lookup', description: 'Look up', parameters: { type: 'object' } } }
const fixtures = [
  {
    providerName: 'anthropic', model: 'claude-sonnet-4',
    url: 'https://api.anthropic.com/v1/messages/count_tokens',
    headers: { 'x-api-key': 'test key/&', 'anthropic-version': '2023-06-01' },
    response: { input_tokens: 42 },
    body: { model: 'claude-sonnet-4', system: 'Rules', messages: [{ role: 'user', content: 'Hello' }], tools: [{ name: 'lookup', description: 'Look up', input_schema: { type: 'object' } }] },
  },
  {
    providerName: 'openai', model: 'gpt-5-mini',
    url: 'https://api.openai.com/v1/responses/input_tokens',
    headers: { Authorization: 'Bearer test key/&' }, response: { input_tokens: 42 },
    body: { model: 'gpt-5-mini', input: [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Hello' }], tools: [tool] },
  },
  {
    providerName: 'gemini', model: 'gemini/flash',
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini%2Fflash:countTokens?key=test%20key%2F%26',
    headers: {}, response: { totalTokens: 42 },
    body: { systemInstruction: { parts: [{ text: 'Rules' }] }, contents: [{ role: 'user', parts: [{ text: 'Hello' }] }], tools: [{ functionDeclarations: [{ name: 'lookup', description: 'Look up', parameters: { type: 'object' } }] }] },
  },
]

function options(fixture: typeof fixtures[number]): CountOptions {
  return { providerName: fixture.providerName, model: fixture.model, credential: 'test key/&', conversationId: 'conv', messages: [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Hello' }], tools: [tool] }
}

beforeEach(() => { state.request.mockReset(); state.abort.mockReset() })
afterEach(() => { vi.useRealTimers() })

describe.each(fixtures)('$providerName token preflight', (fixture) => {
  it('sends the authenticated request and returns the successful provider count', async () => {
    vi.useFakeTimers()
    state.request.mockResolvedValueOnce({ status: 200, data: JSON.stringify(fixture.response) })
    let result: Awaited<ReturnType<typeof countProviderInputTokens>> | undefined
    const task = countProviderInputTokens(options(fixture)).then((value) => { result = value })
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toEqual({ inputTokens: 42, quality: 'provider', source: fixture.providerName, model: fixture.model })
    await task
    expect(state.request).toHaveBeenCalledTimes(1)
    const [url, config, body, conversationId] = state.request.mock.calls[0]
    expect(url).toBe(fixture.url)
    expect(config).toEqual({ method: 'POST', headers: { 'Content-Type': 'application/json', ...fixture.headers, 'Content-Length': String(Buffer.byteLength(body)) } })
    expect(JSON.parse(body)).toEqual(fixture.body)
    expect(conversationId).toBe('conv')
    expect(state.abort).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    { status: 400, data: '{"input_tokens":42,"totalTokens":42}' },
    { status: 404, data: '{}' },
    { status: 503, data: '{}' },
    { status: 200, data: 'invalid json' },
    { status: 200, data: '{}' },
    { status: 200, data: '{"input_tokens":"42","totalTokens":"42"}' },
  ])('returns null for unavailable or malformed responses: $status $data', async (response) => {
    state.request.mockResolvedValueOnce(response)
    await expect(countProviderInputTokens(options(fixture))).resolves.toBeNull()
    expect(state.request).toHaveBeenCalledTimes(1)
    if (response.status >= 400 || response.data === 'invalid json') {
      expect(state.abort).toHaveBeenCalledExactlyOnceWith('conv')
    } else {
      expect(state.abort).not.toHaveBeenCalled()
    }
  })

  it('returns null on transport failure', async () => {
    state.request.mockImplementationOnce(async () => { throw new Error('offline') })
    await expect(countProviderInputTokens(options(fixture))).resolves.toBeNull()
    expect(state.request).toHaveBeenCalledTimes(1)
    expect(state.abort).toHaveBeenCalledExactlyOnceWith('conv')
  })

  it('does not abort a conversation when none was supplied', async () => {
    state.request.mockRejectedValueOnce(new Error('offline'))
    await expect(countProviderInputTokens({ ...options(fixture), conversationId: undefined })).resolves.toBeNull()
    expect(state.abort).not.toHaveBeenCalled()
  })

  it('omits absent system instructions and tools', async () => {
    state.request.mockResolvedValueOnce({ status: 200, data: JSON.stringify(fixture.response) })
    expect(await countProviderInputTokens({ ...options(fixture), messages: [{ role: 'user', content: 'Plain' }], tools: [] })).toMatchObject({ inputTokens: 42 })
    const expected = fixture.providerName === 'anthropic'
      ? { model: fixture.model, messages: [{ role: 'user', content: 'Plain' }] }
      : fixture.providerName === 'openai'
        ? { model: fixture.model, input: [{ role: 'user', content: 'Plain' }] }
        : { contents: [{ role: 'user', parts: [{ text: 'Plain' }] }] }
    expect(JSON.parse(state.request.mock.calls[0][2])).toEqual(expected)
  })

  it('times out at 1500ms and cancels the conversation stream', async () => {
    vi.useFakeTimers()
    state.request.mockReturnValueOnce(new Promise(() => {}))
    let settled = false
    const task = countProviderInputTokens(options(fixture)).then((result) => { settled = true; return result })
    await vi.advanceTimersByTimeAsync(1499)
    expect(settled).toBe(false)
    expect(state.abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    await expect(task).resolves.toBeNull()
    expect(state.abort).toHaveBeenCalledExactlyOnceWith('conv')
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('preserves Gemini roles and structured content while filtering system messages', async () => {
  const content = [{ type: 'text' as const, text: 'Structured' }]
  state.request.mockResolvedValueOnce({ status: 200, data: '{"totalTokens":7}' })
  await expect(countProviderInputTokens({ ...options(fixtures[2]), tools: [], messages: [
    { role: 'system', content }, { role: 'user', content }, { role: 'assistant', content: 'Answer' },
  ] })).resolves.toMatchObject({ inputTokens: 7 })
  expect(JSON.parse(state.request.mock.calls[0][2])).toEqual({
    systemInstruction: { parts: [{ text: '[{"type":"text","text":"Structured"}]' }] },
    contents: [
      { role: 'user', parts: [{ text: '[{"type":"text","text":"Structured"}]' }] },
      { role: 'model', parts: [{ text: 'Answer' }] },
    ],
  })
})

it('does not request a count for unsupported providers', async () => {
  await expect(countProviderInputTokens({ ...options(fixtures[0]), providerName: 'unsupported' })).resolves.toBeNull()
  expect(state.request).not.toHaveBeenCalled()
})
