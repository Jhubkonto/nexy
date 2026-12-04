import type { Database } from 'better-sqlite3'
import { CLAUDE_CLI_MODES, CODEX_CLI_MODES } from '../shared/types'

export interface ConversationModeState {
  cliSpeedOverride: import('../shared/types').CliSpeed | null
  thinkingEffortOverride: string | null
  fullAutoApproveOverride: number | null
  agenticModeOverride: number | null
  terminalSandboxOverride: number | null
  cliModeOverride: string | null
  codexExecutionModeOverride: string | null
}

/** Both transports use the same partial-update and permission-mode rules. */
export function updateConversationMode(db: Database, conversationId: string, input: unknown): ConversationModeState {
  if (!conversationId || typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Invalid conversation mode request')
  const mode = input as Record<string, unknown>
  const existing = db.prepare('SELECT thinking_effort_override, full_auto_approve_override, agentic_mode_override, terminal_sandbox_override, cli_mode_override, codex_execution_mode_override, cli_speed_override, cli_backend FROM conversations WHERE id = ?')
    .get(conversationId) as Record<string, string | number | null> | undefined
  if (!existing) throw new Error('Conversation not found')
  const select = (key: string, column: string, normalize: (value: unknown) => string | number | null) =>
    Object.prototype.hasOwnProperty.call(mode, key) ? normalize(mode[key]) : existing[column] ?? null
  const boolean = (value: unknown) => value === true ? 1 : value === false ? 0 : null
  const enumValue = (values: readonly string[]) => (value: unknown) => typeof value === 'string' && values.includes(value) ? value : null
  const state: ConversationModeState = {
    cliSpeedOverride: select('cliSpeedOverride', 'cli_speed_override', enumValue(['standard', 'fast', 'ultrafast'])) as ConversationModeState['cliSpeedOverride'],
    thinkingEffortOverride: select('thinkingEffortOverride', 'thinking_effort_override', enumValue(['low', 'medium', 'high', 'max', 'disabled'])) as string | null,
    fullAutoApproveOverride: select('fullAutoApproveOverride', 'full_auto_approve_override', boolean) as number | null,
    agenticModeOverride: select('agenticModeOverride', 'agentic_mode_override', boolean) as number | null,
    terminalSandboxOverride: select('terminalSandboxOverride', 'terminal_sandbox_override', boolean) as number | null,
    cliModeOverride: select('cliModeOverride', 'cli_mode_override', enumValue([...CLAUDE_CLI_MODES, ...CODEX_CLI_MODES])) as string | null,
    codexExecutionModeOverride: select('codexExecutionModeOverride', 'codex_execution_mode_override', enumValue(['plan'])) as string | null,
  }
  if (existing.cli_backend === 'claude-cli' && state.cliSpeedOverride === 'ultrafast') state.cliSpeedOverride = null
  db.prepare('UPDATE conversations SET thinking_effort_override = ?, full_auto_approve_override = ?, agentic_mode_override = ?, terminal_sandbox_override = ?, cli_mode_override = ?, codex_execution_mode_override = ?, cli_speed_override = ?, updated_at = ? WHERE id = ?')
    .run(state.thinkingEffortOverride, state.fullAutoApproveOverride, state.agenticModeOverride, state.terminalSandboxOverride,
      state.cliModeOverride, state.codexExecutionModeOverride, state.cliSpeedOverride, Date.now(), conversationId)
  return state
}
