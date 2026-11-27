import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlanHandoff } from '../plan-handoff'

afterEach(() => vi.useRealTimers())

describe('plan handoff', () => {
  it('coalesces duplicate submissions and launches once after persistence and mode clearing', async () => {
    vi.useFakeTimers()
    let accept!: (accepted: boolean) => void
    const events: string[] = []
    const requestApproval = vi.fn(() => new Promise<boolean>((resolve) => { accept = resolve }))
    const handoff = createPlanHandoff({ requestApproval, onPlan: () => events.push('plan') })
    const first = handoff.request('Approved plan')
    const duplicate = handoff.request('Another plan')
    expect(duplicate).toBe(first)
    accept(true)
    await first
    await handoff.request('Repeated plan')
    events.push('persist response and artifact')
    const clear = vi.fn(() => { events.push('clear mode') })
    const launch = vi.fn(async () => { events.push('implementation') })
    expect(handoff.commit(clear, launch, vi.fn())).toBe(true)
    expect(handoff.commit(clear, launch, vi.fn())).toBe(false)
    expect(launch).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(requestApproval).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['plan', 'persist response and artifact', 'clear mode', 'implementation'])
  })

  it('keeps a declined plan active and permits a revised submission', async () => {
    const requestApproval = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const handoff = createPlanHandoff({ requestApproval, onPlan: vi.fn() })
    expect(await handoff.request('First plan')).toBe(false)
    expect(handoff.isApproved()).toBe(false)
    const clear = vi.fn()
    expect(handoff.commit(clear, vi.fn(), vi.fn())).toBe(false)
    expect(clear).not.toHaveBeenCalled()
    expect(await handoff.request('Revised plan')).toBe(true)
  })

  it('does not accept approval after cancellation', async () => {
    let active = true
    const handoff = createPlanHandoff({
      onPlan: vi.fn(), assertActive: () => { if (!active) throw new Error('cancelled') },
      requestApproval: async () => { active = false; return true },
    })
    await expect(handoff.request('Plan')).rejects.toThrow('cancelled')
    expect(handoff.isApproved()).toBe(false)
    expect(handoff.commit(vi.fn(), vi.fn(), vi.fn())).toBe(false)
  })

  it('checks cancellation again before queued implementation and reports dispatch failures', async () => {
    vi.useFakeTimers()
    let active = true
    const handoff = createPlanHandoff({ onPlan: vi.fn(), requestApproval: async () => true,
      assertActive: () => { if (!active) throw new Error('cancelled') } })
    await handoff.request('Plan')
    const launch = vi.fn()
    const onError = vi.fn()
    handoff.commit(vi.fn(), launch, onError)
    active = false
    await vi.runAllTimersAsync()
    expect(launch).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'cancelled' }))
  })
})
