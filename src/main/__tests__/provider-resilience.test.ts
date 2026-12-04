import { afterEach, describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

import {
  callWithResilience,
  isRetryableProviderError,
  isForcedToolChoiceRejection,
} from '../provider-resilience'
import type { ProviderNonStreamResult } from '../provider-types'

const ok: ProviderNonStreamResult = { content: 'ok', toolCalls: [] }
const noSleep = async () => {}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function httpError(status: number, message = 'boom'): Error {
  const err = new Error(message)
  ;(err as Error & { status?: number }).status = status
  return err
}

describe('isRetryableProviderError', () => {
  it.each([undefined, null, 'network error', { message: 'fetch failed', status: 503 }])('rejects non-Error values: %s', (value) => {
    expect(isRetryableProviderError(value)).toBe(false)
    expect(isForcedToolChoiceRejection(value)).toBe(false)
  })

  it('does not retry an ordinary Error without an HTTP status', () => {
    expect(isRetryableProviderError(new Error('ordinary failure'))).toBe(false)
  })

  it.each(['ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'network error', 'fetch failed', 'timeout', 'timedout', 'time out', 'timed out'])('retries network diagnostic %s', (message) => {
    expect(isRetryableProviderError(new Error(message))).toBe(true)
  })
  it('classifies 429 and 5xx as retryable', () => {
    for (const s of [429, 500, 502, 503, 504]) {
      expect(isRetryableProviderError(httpError(s))).toBe(true)
    }
  })

  it('does not retry 4xx client errors (other than 429)', () => {
    for (const s of [400, 401, 403, 404, 422]) {
      expect(isRetryableProviderError(httpError(s))).toBe(false)
    }
  })

  it('classifies transient network errors as retryable', () => {
    expect(isRetryableProviderError(new Error('socket hang up'))).toBe(true)
    expect(isRetryableProviderError(new Error('read ECONNRESET'))).toBe(true)
  })
})

describe('isForcedToolChoiceRejection', () => {
  it.each(['toolchoice not  supported', 'TOOL CHOICE cannot be set', 'tool_choice must be auto'])('accepts supported rejection spelling: %s', (message) => {
    expect(isForcedToolChoiceRejection(new Error(message))).toBe(true)
  })
  it.each(['unsupported model', 'tool_choice is configured'])('requires both the tool-choice name and rejection reason: %s', (message) => {
    expect(isForcedToolChoiceRejection(new Error(message))).toBe(false)
  })
  it('detects endpoints that reject forced tool choice', () => {
    expect(isForcedToolChoiceRejection(new Error('tool_choice "required" is not supported by this model'))).toBe(true)
    expect(isForcedToolChoiceRejection(new Error('Invalid tool_choice value'))).toBe(true)
  })

  it('ignores unrelated errors', () => {
    expect(isForcedToolChoiceRejection(new Error('rate limit exceeded'))).toBe(false)
  })
})

describe('callWithResilience', () => {
  it('does not downgrade a request that already uses auto', async () => {
    const error = new Error('tool_choice is unsupported')
    const send = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(ok)
    const sleep = vi.fn(async () => {})
    expect(await callWithResilience(send, 'auto', sleep).catch((failure) => failure)).toBe(error)
    expect(send.mock.calls).toEqual([['auto']])
    expect(sleep).not.toHaveBeenCalled()
  })

  it.each([0, 0.99999])('retains the full jitter interval at random=%s', async (random) => {
    vi.spyOn(Math, 'random').mockReturnValue(random)
    let attempts = 0
    const error = httpError(503)
    const send = vi.fn(async () => { if (++attempts > 5) return ok; throw error })
    const sleep = vi.fn(async (_ms: number) => {})
    expect(await callWithResilience(send, 'auto', sleep).catch((failure) => failure)).toBe(error)
    expect(send).toHaveBeenCalledTimes(4)
    expect(sleep.mock.calls).toEqual(random === 0 ? [[1000], [2000], [4000]] : [[1249], [2249], [4249]])
  })
  it('retries a transient failure then succeeds', async () => {
    const send = vi.fn<(c: string) => Promise<ProviderNonStreamResult>>()
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce(ok)

    const result = await callWithResilience(send as never, 'auto', noSleep)
    expect(result).toBe(ok)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('makes four attempts with three exponential delays, then rethrows the original error', async () => {
    const error = httpError(500)
    // Resolve beyond the contract so an unbounded retry mutant fails an assertion
    // instead of starving the runner with an endless chain of rejected promises.
    let attempts = 0
    const send = vi.fn(async () => { if (++attempts > 5) return ok; throw error })
    const sleep = vi.fn(async (_ms: number) => {})
    expect(await callWithResilience(send, 'auto', sleep).catch((failure) => failure)).toBe(error)
    expect(send).toHaveBeenCalledTimes(4)
    expect(sleep).toHaveBeenCalledTimes(3)
    for (const [index, minimum] of [1000, 2000, 4000].entries()) {
      expect(sleep.mock.calls[index][0]).toBeGreaterThanOrEqual(minimum)
      expect(sleep.mock.calls[index][0]).toBeLessThanOrEqual(minimum + 249)
    }
  })

  it('does not retry non-retryable errors', async () => {
    const send = vi.fn().mockRejectedValue(httpError(400))
    const sleep = vi.fn(async (_ms: number) => {})
    await expect(callWithResilience(send, 'auto', sleep)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('uses the default sleep to defer a retry for the full initial delay', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const send = vi.fn().mockRejectedValueOnce(httpError(503)).mockResolvedValue(ok)
    let result: ProviderNonStreamResult | undefined
    const task = callWithResilience(send, 'auto').then((value) => { result = value })
    await vi.advanceTimersByTimeAsync(999)
    expect(send).toHaveBeenCalledTimes(1)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(result).toBe(ok)
    await task
  })

  it('downgrades required→auto once when the endpoint rejects forced tool choice', async () => {
    const seenChoices: string[] = []
    const send = vi.fn(async (choice: string) => {
      seenChoices.push(choice)
      if (choice === 'required') throw new Error('tool_choice: required is not supported')
      return ok
    })

    const result = await callWithResilience(send as never, 'required', noSleep)
    expect(result).toBe(ok)
    expect(seenChoices).toEqual(['required', 'auto'])
  })

  it('retains the downgrade through a transient retry and then rejects another tool-choice error', async () => {
    const final = new Error('Invalid tool_choice value')
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('tool_choice required is not supported'))
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(final)
    const sleep = vi.fn(async (_ms: number) => {})
    await expect(callWithResilience(send, 'required', sleep)).rejects.toBe(final)
    expect(send.mock.calls).toEqual([['required'], ['auto'], ['auto']])
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(1000)
    expect(sleep.mock.calls[0][0]).toBeLessThanOrEqual(1249)
  })
})
