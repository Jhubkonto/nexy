import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HermesTurnWatchdog } from '../cli-adapters/hermes-watchdog'
import { hermesDiagnosticStatus } from '../cli-adapters/hermes-status'
import { validateHermesInactivity } from '../../shared/hermes'

describe('Hermes watchdog state boundaries', () => {
  const activity = vi.fn()
  const timeout = vi.fn()
  let watchdog: HermesTurnWatchdog
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    watchdog = new HermesTurnWatchdog({ warningSeconds: 120, cancelSeconds: 300 }, activity, timeout)
  })
  afterEach(() => { watchdog.dispose(); vi.useRealTimers() })

  it('restarts the model timer after all concurrent approvals finish', async () => {
    watchdog.approval(true)
    watchdog.approval(true)
    await vi.advanceTimersByTimeAsync(600_000)
    watchdog.approval(false)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(timeout).not.toHaveBeenCalled()
    watchdog.approval(false)
    await vi.advanceTimersByTimeAsync(299_999)
    expect(timeout).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(timeout).toHaveBeenCalledOnce()
  })

  it('resets a tool warning on meaningful progress, not repeated in_progress status', async () => {
    watchdog.tool('one', 'in_progress', false)
    await vi.advanceTimersByTimeAsync(200_000)
    watchdog.tool('one', 'in_progress', true)
    await vi.advanceTimersByTimeAsync(200_000)
    watchdog.tool('one', 'in_progress', false)
    expect(activity).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100_000)
    expect(activity).toHaveBeenCalledOnce()
    expect(timeout).not.toHaveBeenCalled()
    watchdog.tool('one', 'failed', false)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(timeout).toHaveBeenCalledOnce()
  })

  it('ignores stale callbacks after disposal', async () => {
    watchdog.dispose()
    watchdog.progress()
    watchdog.approval(false)
    watchdog.tool('late', 'in_progress', true)
    await vi.advanceTimersByTimeAsync(1_000_000)
    expect(activity).not.toHaveBeenCalled()
    expect(timeout).not.toHaveBeenCalled()
  })
})

describe('Hermes timeout validation and status sanitization', () => {
  it.each([null, {}, { warningSeconds: 0, cancelSeconds: 300 }, { warningSeconds: 300, cancelSeconds: 120 }, { warningSeconds: 120, cancelSeconds: 120 }, { warningSeconds: 1.5, cancelSeconds: 300 }, { warningSeconds: 1, cancelSeconds: Infinity }, { warningSeconds: 1, cancelSeconds: 86401 }])('rejects invalid timeouts: %j', (value) => {
    expect(() => validateHermesInactivity(value)).toThrow('Hermes timeouts')
  })
  it('accepts valid boundary values', () => {
    expect(validateHermesInactivity({ warningSeconds: 1, cancelSeconds: 86400 })).toEqual({ warningSeconds: 1, cancelSeconds: 86400 })
  })
  it.each([
    ['automatic recovery cycle 5/5 SECRET', 'Hermes connection recovery 5/5'],
    ['Provider unavailable (timeout) — auto-recovery cycle 5/5, retrying in 60s SECRET', 'Hermes connection recovery 5/5; retrying in 60 seconds'],
    ['\u001b[33mretrying in 60s\u001b[0m secret', 'Hermes retrying the model connection in 60 seconds'],
    ['Retrying request to /chat/completions in 0.45 seconds', 'Hermes retrying the model connection in 0.45 seconds'],
    ['ConnectTimeout: secret', 'Hermes model connection failed; waiting for recovery'],
    ['unrecognized private diagnostic', undefined],
  ])('normalizes known diagnostic: %s', (line, expected) => {
    expect(hermesDiagnosticStatus(line)).toBe(expected)
  })
})
