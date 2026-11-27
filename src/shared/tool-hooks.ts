export type ToolHookEventName = 'PreToolUse' | 'PostToolUse'

export interface ToolHookConfig {
  enabled: boolean
  event: ToolHookEventName
  /** Exact registered provider tool name, or * for all tools. */
  toolName: string
  command: string
  timeoutMs?: number
}

export interface ToolHookEvent {
  version: 1
  event: ToolHookEventName
  toolCallId: string
  conversationId: string | null
  projectId: string | null
  agentId: string | null
  toolName: string
  arguments: Record<string, unknown>
  success?: boolean
  result?: string
}

export function normalizeToolHooks(value: unknown): ToolHookConfig[] {
  if (!Array.isArray(value)) return []
  return value.filter((hook) => hook && typeof hook === 'object' &&
    (hook.event === 'PreToolUse' || hook.event === 'PostToolUse') &&
    typeof hook.toolName === 'string' && hook.toolName.trim() &&
    typeof hook.command === 'string').map((hook) => ({
      enabled: hook.enabled === true,
      event: hook.event,
      toolName: hook.toolName.trim(),
      command: hook.command,
      timeoutMs: typeof hook.timeoutMs === 'number' && Number.isFinite(hook.timeoutMs)
        ? Math.max(1, Math.min(60_000, hook.timeoutMs)) : 10_000,
    }))
}
