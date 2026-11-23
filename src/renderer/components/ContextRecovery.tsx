import { useEffect, useState } from 'react'
import { isApiError, type ConversationCompressionDraft, type StructuredConversationSummary } from '../../shared/types'
import { parseContextBudgetReport, type ContextBudgetReport } from '../../shared/context-budget'
import { ContextBudgetDetails } from './ContextInspector'
import { Button } from './ui/primitives'

export function ContextRecovery({ conversationId, requestId, onRetry, onEdit, onNewChat }: {
  conversationId: string; requestId: string; onRetry: () => Promise<void>; onEdit: () => void; onNewChat: () => void
}) {
  const [draft, setDraft] = useState<ConversationCompressionDraft | null>(null)
  const [report, setReport] = useState<ContextBudgetReport | null>(null)
  const [details, setDetails] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    void window.api.getMessages(conversationId).then((rows) => {
      if (cancelled || !Array.isArray(rows)) return
      const row = rows.find((message) => message.id === requestId)
      try { setReport(parseContextBudgetReport(JSON.parse(row?.context_snapshot ?? '{}').contextBudget)) } catch { /* Older snapshots have no report. */ }
    })
    return () => { cancelled = true }
  }, [conversationId, requestId])
  const prepare = async () => {
    setBusy(true); setError('')
    try {
      const result = await window.api.prepareConversationCompressionSummary(conversationId, true)
      if (isApiError(result)) throw new Error(result.error)
      setDraft(result)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to prepare a summary.') }
    finally { setBusy(false) }
  }
  const apply = async () => {
    if (!draft) return
    setBusy(true); setError('')
    try {
      const result = await window.api.saveConversationCompressionSummary({ conversationId, summarizedMessageCount: draft.summarized_message_count,
        retainedMessageCount: draft.retained_message_count, estimatedTokensBefore: draft.estimated_tokens_before, targetBudget: draft.target_budget,
        strategy: draft.strategy, sourceRevision: draft.sourceRevision, sections: draft.sections })
      if (isApiError(result)) throw new Error(result.error)
      await onRetry()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to apply the summary.') }
    finally { setBusy(false) }
  }
  return <section role="region" aria-label="Context size recovery" className="m-3 rounded-lg border border-nexy-error bg-white dark:bg-gray-900 p-4 space-y-3">
    <p>This request is too large. Your message and conversation are saved.</p>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => void prepare()}>{busy ? 'Preparing...' : 'Review smaller context'}</Button>
      <Button onClick={onEdit}>Edit message or attachments</Button>
      <Button onClick={onNewChat}>Start a new chat</Button>
      <Button onClick={() => setDetails(!details)}>View details</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {details && (report ? <ContextBudgetDetails report={report} /> : <p>Saved backend details are unavailable for this older request.</p>)}
    {details && report?.failure?.diagnostics && <pre className="whitespace-pre-wrap break-words">{report.failure.diagnostics}</pre>}
    {draft && <div className="space-y-2">
      <p>Summarize {draft.summarized_message_count} older messages; retain {draft.retained_message_count} messages, including your current input. Estimated history: {draft.estimated_tokens_before.toLocaleString()} to {draft.estimated_tokens_after.toLocaleString()} tokens.</p>
      {(Object.keys(draft.sections) as (keyof StructuredConversationSummary)[]).map((key) => <label className="block" key={key}>
        {key.replace(/([A-Z])/g, ' $1')}
        <textarea className="block w-full border rounded p-2 bg-transparent" aria-label={key} value={draft.sections[key].join('\n')}
          onChange={(event) => setDraft({ ...draft, sections: { ...draft.sections, [key]: event.target.value.split('\n') } })} />
      </label>)}
      <Button disabled={busy} onClick={() => void apply()}>Apply summary and retry</Button>
      <Button onClick={() => setDraft(null)}>Cancel</Button>
    </div>}
  </section>
}
