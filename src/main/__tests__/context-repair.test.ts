import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'
import { historyFromRows, historyRevision, loadConversationHistory } from '../conversation-continuity'
import { restoreProviderHistory } from '../provider-history'
import { applyRollingContextCompression, estimateMessageTokens } from '../context-compression'
import { prepareContextRecoverySummary, saveConversationCompressionSummary } from '../conversation-compression'
import { assertContextFits, buildContextBudgetReport, contextBackendError } from '../context-budget'
import { assertCodexSubmission, CODEX_MAX_INPUT_CHARACTERS, ContextSizeError, countCharacters, prepareCodexSubmission } from '../../shared/context-budget'
import { ChatTurnEmitter } from '../chat-turn-emitter'

const databases: Database.Database[] = []
function setup() {
  const db = new Database(':memory:'); databases.push(db)
  initializeBaseSchema(db); runMigrations(db)
  db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c', 'repair', 1, 1)").run()
  return db
}
function add(db: Database.Database, id: string, role: string, content: string) {
  db.prepare('INSERT INTO messages (id, conversation_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)').run(id, 'c', role, content, Date.now())
}
afterEach(() => databases.splice(0).forEach((db) => db.close()))
const sections = { goals: ['Preserve the explicit requirement'], decisions: [], constraints: ['Do not push'], filesTouched: [], commandsRun: [], openQuestions: [], nextActions: ['Continue'], recentContextNotes: [] }

describe('context repair', () => {
  it('budgets submitted user images while excluding historical tool images and results', () => {
    const image = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,c2F2ZWQ=' } }
    expect(estimateMessageTokens({ role: 'user', content: 'Inspect', replay: [{ role: 'user', content: [image] }] })).toBeGreaterThan(1000)
    expect(estimateMessageTokens({ role: 'assistant', content: 'Answer', replay: [{ role: 'tool', tool_call_id: 'read', content: 'result'.repeat(10000), images: [{ dataUrl: image.image_url.url }] }] })).toBeLessThan(100)
  })
  it.each(['openai', 'anthropic', 'deepseek', 'codex-cli', 'claude-cli', 'hermes-cli'])('excludes megabytes of tool history across a switch to %s', (provider) => {
    const rows = [{ id: 'u', role: 'user', content: 'Investigate', timestamp: 1 },
      ...Array.from({ length: 369 }, (_, i) => ({ id: `tool-${i}`, role: 'tool-call', content: JSON.stringify({ toolArgs: { secret: 'TOOL_ARGUMENT_SENTINEL' }, toolResult: 'TOOL_RESULT_SENTINEL'.repeat(600) }), timestamp: 2 })),
      { id: 'a', role: 'assistant', content: 'Here is the answer.', timestamp: 3, continuation_json: JSON.stringify({ version: 1, backend: 'deepseek', status: 'complete', exchange: [
        { role: 'assistant', content: null, reasoning_content: 'REASONING_SENTINEL', tool_calls: [{ id: 'read', type: 'function', function: { name: 'read', arguments: 'TOOL_ARGUMENT_SENTINEL' } }] },
        { role: 'tool', tool_call_id: 'read', content: 'TOOL_RESULT_SENTINEL', images: [{ dataUrl: 'TOOL_IMAGE_SENTINEL' }] },
        { role: 'assistant', content: 'Here is the answer.' }] }) }]
    const restored = restoreProviderHistory(historyFromRows(rows, provider), provider)
    expect(restored).toEqual([{ role: 'user', content: 'Investigate' }, { role: 'assistant', content: 'Here is the answer.' }])
    expect(JSON.stringify(restored)).not.toContain('SENTINEL')
  })
  it.each([-1, 0, 1])('checks the exact Codex character boundary (%i)', (offset) => {
    const text = 'a'.repeat(CODEX_MAX_INPUT_CHARACTERS + offset)
    if (offset > 0) expect(() => assertCodexSubmission(text)).toThrow(ContextSizeError)
    else expect(() => assertCodexSubmission(text)).not.toThrow()
  })
  it('distinguishes Unicode scalars, UTF-16 units and bytes, including instruction framing', () => {
    expect(countCharacters('A\u{1F600}e\u0301')).toBe(4)
    const text = prepareCodexSubmission('\u{1F600}'.repeat(CODEX_MAX_INPUT_CHARACTERS - 13), 'x')
    expect(() => assertCodexSubmission(text)).not.toThrow()
    expect(() => assertCodexSubmission(text + 'ab')).toThrow(ContextSizeError)
  })
  it('rejects character overflow even though the token window fits, and saves independent measurements', () => {
    const report = buildContextBudgetReport({ backend: 'codex-cli', model: 'fixture', outputReserve: 8192,
      limit: { tokens: 500000, confidence: 'high', source: 'metadata' }, tools: [],
      messages: [{ role: 'user', content: 'a'.repeat(1302144) }] })
    expect(report.inputTokens).toBeLessThan(400000)
    expect(() => assertContextFits(report)).toThrow(ContextSizeError)
    expect(report.failure).toMatchObject({ limitType: 'characters', actual: 1302144, maximum: 1048576 })
  })
  it('recognizes legacy Codex stderr as corrective rather than unchanged retry', () => {
    const failure = contextBackendError(new Error('codex exited with code 1: Input exceeds the maximum length of 1048576 characters. {"input_error_code":"input_too_large","max_chars":1048576,"actual_chars":1302144}')) as ContextSizeError
    expect(failure.failure).toMatchObject({ actual: 1302144, maximum: 1048576 })
    const send = vi.fn(), onContextFailure = vi.fn()
    new ChatTurnEmitter('c', { sendDesktop: send, onContextFailure }).streamError({ type: 'api', message: failure.failure.diagnostics!, retryable: true })
    expect(send).toHaveBeenCalledWith('chat:stream-error', expect.objectContaining({ type: 'context_size', retryable: false }))
    expect(onContextFailure).toHaveBeenCalled()
  })
  it('previews bounded text-only summaries, applies approval across reopen and reuses the pending message', async () => {
    const db = setup()
    add(db, 'u1', 'user', 'Explicit requirement '.repeat(1500)); add(db, 't', 'tool-call', 'TOOL_SENTINEL'.repeat(2000)); add(db, 'a1', 'assistant', 'Answer '.repeat(2000)); add(db, 'pending', 'user', 'Continue')
    const generate = vi.fn(async () => JSON.stringify(sections))
    const draft = await prepareContextRecoverySummary(db, 'c', generate)
    expect(generate.mock.calls.length).toBeGreaterThan(1)
    for (const call of generate.mock.calls as unknown as [string][]) {
      expect(call[0].length).toBeLessThan(20000); expect(call[0]).not.toContain('TOOL_SENTINEL')
    }
    expect(db.prepare('SELECT * FROM conversation_summaries').all()).toHaveLength(0)
    saveConversationCompressionSummary(db, { conversationId: 'c', sourceRevision: draft.sourceRevision, summarizedMessageCount: draft.summarized_message_count,
      retainedMessageCount: draft.retained_message_count, estimatedTokensBefore: draft.estimated_tokens_before, targetBudget: draft.target_budget, strategy: draft.strategy, sections: draft.sections })
    add(db, 'error', 'assistant', 'This request is too large for Codex. Your message and conversation are saved.')
    // Regeneration removes the rejected assistant response after summary approval.
    db.prepare("DELETE FROM messages WHERE id = 'error'").run()
    const reopened = new Database(db.serialize()); databases.push(reopened)
    const history = loadConversationHistory(reopened, 'c', 'pending')
    expect(historyRevision(history)).toBe(draft.sourceRevision)
    const selected = applyRollingContextCompression(reopened, 'c', history, null, Infinity)
    expect(selected.messages).toHaveLength(1); expect(selected.messages[0].content).toContain('Do not push')
    expect(reopened.prepare("SELECT COUNT(*) as n FROM messages WHERE role = 'user'").get()).toEqual({ n: 2 })
    add(reopened, 'answer', 'assistant', 'Recovered answer'); add(reopened, 'followup', 'user', 'Next question')
    expect(applyRollingContextCompression(reopened, 'c', loadConversationHistory(reopened, 'c', 'followup'), null, Infinity).messages[0].content).toContain('Do not push')
    reopened.prepare("UPDATE messages SET content = 'Changed requirement' WHERE id = 'u1'").run()
    expect(applyRollingContextCompression(reopened, 'c', loadConversationHistory(reopened, 'c', 'followup'), null, Infinity).messages[0].content).toBe('Changed requirement')
  })
  it('leaves storage unchanged when summary generation fails', async () => {
    const db = setup(); add(db, 'u', 'user', 'Older text'); add(db, 'a', 'assistant', 'Answer'); add(db, 'pending', 'user', 'Continue')
    await expect(prepareContextRecoverySummary(db, 'c', async () => '{invalid')).rejects.toThrow('Summary generation failed')
    expect(db.prepare('SELECT * FROM conversation_summaries').all()).toHaveLength(0)
    expect(db.prepare('SELECT * FROM messages').all()).toHaveLength(3)
  })
})
