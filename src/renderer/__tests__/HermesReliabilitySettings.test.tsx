import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setupMockApi } from '../../test/mocks/api'
import { HermesReliabilitySettings } from '../components/settings/HermesReliabilitySettings'

let api: ReturnType<typeof setupMockApi>
beforeEach(() => { api = setupMockApi() })

describe('Hermes reliability settings', () => {
  it('loads persisted values, validates the pair, and saves together', async () => {
    api.getSettings.mockResolvedValue({ hermes_inactivity: '{"warningSeconds":60,"cancelSeconds":180}' })
    render(<HermesReliabilitySettings />)
    const warning = screen.getByLabelText('Hermes warning seconds')
    const cancellation = screen.getByLabelText('Hermes cancellation seconds')
    await waitFor(() => expect(warning).toHaveValue(60))
    fireEvent.change(cancellation, { target: { value: '30' } })
    fireEvent.click(screen.getByText('Save timeouts'))
    await screen.findByText(/Hermes timeouts must/)
    expect(api.setSetting).not.toHaveBeenCalled()
    fireEvent.change(cancellation, { target: { value: '240' } })
    fireEvent.click(screen.getByText('Save timeouts'))
    await screen.findByText(/Timeouts saved/)
    expect(api.setSetting).toHaveBeenCalledWith('hermes_inactivity', '{"warningSeconds":60,"cancelSeconds":240}')
  })

  it('checks the chosen profile and ignores results from a previous selection', async () => {
    api.listHermesProfiles.mockResolvedValue([{ name: 'default', isDefault: true }, { name: 'local', isDefault: false }])
    let resolve!: (value: unknown) => void
    api.testHermesConnection.mockImplementationOnce(() => new Promise((callback) => { resolve = callback }))
    render(<HermesReliabilitySettings />)
    const test = screen.getByText('Test connection')
    await waitFor(() => expect(test).toBeEnabled())
    fireEvent.click(test)
    fireEvent.change(screen.getByLabelText('Hermes connection profile'), { target: { value: 'local' } })
    resolve({ profile: 'default', checks: [{ route: 'model', status: 'unreachable', detail: 'Stale result' }] })
    await waitFor(() => expect(screen.queryByText('Stale result')).not.toBeInTheDocument())
    api.testHermesConnection.mockResolvedValue({ profile: 'local', checks: [{ route: 'model', status: 'authentication-required', detail: 'Endpoint reachable; authentication required.' }] })
    fireEvent.click(screen.getByText('Test connection'))
    await screen.findByText(/Endpoint reachable/)
    expect(api.testHermesConnection).toHaveBeenLastCalledWith('local')
  })

  it('shows persistence failures without claiming the values were saved', async () => {
    api.setSetting.mockRejectedValue(new Error('Database unavailable'))
    render(<HermesReliabilitySettings />)
    await waitFor(() => expect(screen.getByText('Save timeouts')).toBeEnabled())
    fireEvent.click(screen.getByText('Save timeouts'))
    await screen.findByText('Database unavailable')
    expect(screen.queryByText(/Timeouts saved/)).not.toBeInTheDocument()
  })
})
