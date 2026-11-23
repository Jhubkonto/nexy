import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { setupMockApi } from '../../test/mocks/api'
import { ContextRecovery } from '../components/ContextRecovery'

const sections = { goals: ['Keep the requirement'], decisions: [], constraints: ['Do not push'], filesTouched: [], commandsRun: [], openQuestions: [], nextActions: [], recentContextNotes: [] }
const draft = { conversation_id: 'c', summarized_message_count: 12, retained_message_count: 1, omitted_message_count: 0, estimated_tokens_before: 9000, estimated_tokens_after: 1000, target_budget: 2000, strategy: 'reviewed-context-recovery', sourceRevision: 'revision', sections }
function setup(prepare = vi.fn().mockResolvedValue(draft)) {
  const save = vi.fn().mockResolvedValue({ has_summary: true })
  setupMockApi()
  Object.assign(window.api, { getMessages: vi.fn().mockResolvedValue([]), prepareConversationCompressionSummary: prepare, saveConversationCompressionSummary: save })
  const retry = vi.fn().mockResolvedValue(undefined), edit = vi.fn(), newChat = vi.fn()
  render(<ContextRecovery conversationId="c" requestId="u" onRetry={retry} onEdit={edit} onNewChat={newChat} />)
  return { prepare, save, retry, edit, newChat }
}
describe('context size recovery', () => {
  it('previews, edits and applies before retrying the saved request', async () => {
    const { prepare, save, retry } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Review smaller context' }))
    await screen.findByLabelText('constraints')
    expect(prepare).toHaveBeenCalledWith('c', true)
    expect(save).not.toHaveBeenCalled(); expect(retry).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('constraints'), { target: { value: 'Never push changes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply summary and retry' }))
    await waitFor(() => expect(retry).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ sourceRevision: 'revision', sections: expect.objectContaining({ constraints: ['Never push changes'] }) }))
  })
  it('keeps editing and new-chat actions available after summary generation fails', async () => {
    const { edit, newChat, save, retry } = setup(vi.fn().mockRejectedValue(new Error('Summary provider unavailable')))
    fireEvent.click(screen.getByRole('button', { name: 'Review smaller context' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Summary provider unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Edit message or attachments' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start a new chat' }))
    expect(edit).toHaveBeenCalledOnce(); expect(newChat).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled(); expect(retry).not.toHaveBeenCalled()
  })
})
