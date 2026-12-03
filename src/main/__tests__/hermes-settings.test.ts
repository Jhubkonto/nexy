import { beforeEach, describe, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  run: vi.fn(),
  get: vi.fn(),
}))
vi.mock('../database', () => ({ getDatabase: () => ({ prepare: () => ({ get: state.get, run: state.run }) }) }))
vi.mock('../safe-handle', () => ({ safeHandle: (channel: string, handler: (...args: unknown[]) => unknown) => state.handlers.set(channel, handler) }))
vi.mock('../debug-mode', () => ({ setDebugEnabled: vi.fn() }))
vi.mock('../app-lifecycle-settings', () => ({ applyLifecycleSetting: vi.fn() }))
import { registerSettingsHandlers } from '../settings-handlers'
import { getHermesInactivitySettings } from '../hermes-settings'
import { HERMES_INACTIVITY_SETTING } from '../../shared/hermes'

beforeEach(() => { vi.clearAllMocks(); registerSettingsHandlers() })
describe('Hermes inactivity persistence', () => {
  it('validates at the settings boundary and saves both values in one write', () => {
    const save = state.handlers.get('app:set-setting')!
    expect(() => save({}, HERMES_INACTIVITY_SETTING, '{"warningSeconds":300,"cancelSeconds":120}')).toThrow()
    expect(state.run).not.toHaveBeenCalled()
    save({}, HERMES_INACTIVITY_SETTING, '{"warningSeconds":60,"cancelSeconds":180,"extra":"ignored"}')
    expect(state.run).toHaveBeenCalledExactlyOnceWith(HERMES_INACTIVITY_SETTING, '{"warningSeconds":60,"cancelSeconds":180}')
    state.get.mockReturnValue({ value: '{"warningSeconds":60,"cancelSeconds":180}' })
    expect(getHermesInactivitySettings()).toEqual({ warningSeconds: 60, cancelSeconds: 180 })
  })
  it.each([undefined, { value: 'bad json' }, { value: '{"warningSeconds":0,"cancelSeconds":300}' }])('uses defaults for absent or invalid stored settings', (row) => {
    state.get.mockReturnValue(row)
    expect(getHermesInactivitySettings()).toEqual({ warningSeconds: 120, cancelSeconds: 300 })
  })
})
