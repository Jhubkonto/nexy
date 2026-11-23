import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ContextInspector, ContextSnapshotBadge } from '../components/ContextInspector'
import { setupMockApi } from '../../test/mocks/api'
import type { ContextBudgetReport } from '../../shared/context-budget'
import type { ContextSnapshot } from '../hooks/chat-types'

const report: ContextBudgetReport = {
  version: 1, backend: 'claude-cli', model: 'opus', limit: { tokens: 200000, source: 'documented-default', confidence: 'conservative' },
  quality: 'estimate', categories: { userContent: 10, attachments: 20, instructions: 30, projectOrientation: 40, retrievedContext: 0, history: 50, images: 1000, toolDefinitions: 60 },
  inputTokens: 1210, outputReserve: 8192, headroom: 20512, remainingTokens: 170086,
  reductions: ['Wiki: Low relevance'], cliOverhead: true, status: 'ready',
}

beforeEach(() => { setupMockApi() })

describe('context budget inspector', () => {
  it('renders a server-created snapshot without requiring client fields', () => {
    render(<ContextSnapshotBadge snapshot={{ contextBudget: report } as ContextSnapshot} />)
    fireEvent.click(screen.getByRole('button', { name: 'Toggle context snapshot' }))
    expect(screen.getByRole('region', { name: 'Request context breakdown' })).toBeInTheDocument()
    expect(screen.getByText('claude-cli / opus')).toBeInTheDocument()
    expect(screen.getByText('Attachments')).toBeInTheDocument()
    expect(screen.getByText('Tool definitions')).toBeInTheDocument()
    expect(screen.getByText(/Estimated initial request: 1[,.]210 input tokens/)).toBeInTheDocument()
    expect(screen.getByText(/CLI overhead is estimated/)).toBeInTheDocument()
    expect(screen.getByText(/Wiki: Low relevance/)).toBeInTheDocument()
  })

  it('shows the saved prepared request separately from the unsent draft without a fixed capacity', () => {
    render(<ContextInspector systemPrompt="" contextRefs={[]} attachments={[]} images={[]} currentInput="Next question" model="opus"
      historyMessages={[{ role: 'user', contextSnapshot: JSON.stringify({ contextBudget: report }) }]} onClose={() => {}} />)
    expect(screen.getByText(/Prepared request/)).toBeInTheDocument()
    expect(screen.getByText(/Draft:.*capacity resolved when preparing/)).toBeInTheDocument()
    expect(screen.queryByText(/16.0k/)).not.toBeInTheDocument()
  })

  it('handles unknown limits, rejected requests and malformed old reports', () => {
    const unknown = { ...report, status: 'rejected', limit: { tokens: null, source: 'unknown', confidence: 'unknown' }, remainingTokens: null }
    render(<ContextSnapshotBadge snapshot={{ contextBudget: unknown } as ContextSnapshot} />)
    fireEvent.click(screen.getByRole('button', { name: 'Toggle context snapshot' }))
    expect(screen.getByText('Prepared request · rejected')).toBeInTheDocument()
    expect(screen.getByText(/Context limit: Unknown/)).toBeInTheDocument()
  })

  it('separates the initial estimate from cumulative CLI usage and cached input', () => {
    render(<ContextSnapshotBadge snapshot={{ contextBudget: report,
      serverInputTokens: 118126, serverOutputTokens: 486,
      turnTotal: { inputTokens: 118126, outputTokens: 486, requestCount: 1,
        quality: 'provider', source: 'codex-cli', complete: true, cachedInputTokens: 90000 },
    } as ContextSnapshot} />)
    fireEvent.click(screen.getByRole('button', { name: 'Toggle context snapshot' }))
    expect(screen.getByText(/Estimated initial request:/)).toBeInTheDocument()
    expect(screen.getByText('Total turn usage:')).toBeInTheDocument()
    expect(screen.getByText(/Model calls: not reported/)).toBeInTheDocument()
    expect(screen.getByText(/including 90[,.]000 cached input/)).toBeInTheDocument()
    expect(screen.queryByText('Reported turn usage:')).not.toBeInTheDocument()
  })
})
