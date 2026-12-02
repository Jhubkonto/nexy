import { randomUUID } from 'crypto'
import { spawn } from 'child_process'
import { createDeferredCallback, resolveDeferredCallback } from './deferred-callbacks'
import { killProcessTree } from './process-tree'

export interface DeferredJobOptions {
  conversationId: string
  /** Default working directory when the tool call omits its own `cwd`. */
  cwd: string
  agentId?: string | null
  projectId?: string | null
  /** How deep in a fire→re-arm chain this turn already is (see MAX_CHAIN_DEPTH). */
  chainDepth?: number
}

export const deferredJobTool = {
  name: 'run_and_notify',
  description:
    'Run a shell command that may take longer than a normal reply (a build, a long test suite, ' +
    'a slow install) instead of waiting on it directly. Nexy tracks the process and posts the ' +
    'result into this conversation as soon as it finishes, even after this turn ends. ' +
    'Commands use the host shell: cmd.exe (ComSpec) on Windows, /bin/sh on macOS and Linux. ' +
    'Use syntax for that shell, or explicitly invoke another shell if needed. Keep the command in the foreground; Nexy owns background tracking. ' +
    'After an app restart, interrupted jobs are reported as orphaned, without an exit status. ' +
    'Returns immediately with a handle; do not poll for the result ' +
    "yourself and do not promise to 'check back later' — Nexy delivers it.",
  inputSchema: {
    type: 'object',
    required: ['command', 'label'],
    properties: {
      command: { type: 'string', description: 'Shell command to run.' },
      cwd: { type: 'string', description: 'Working directory; defaults to the current project directory.' },
      label: { type: 'string', description: 'Short human-readable description of the job, shown when the result is reported.' },
      timeoutMs: { type: 'number', minimum: 1, maximum: 2_147_483_647, description: 'Optional hard timeout in milliseconds; the process is killed and reported as timed out if it runs longer.' },
    },
  },
}

export function deferredJobValidationError(args: Record<string, unknown>): string | undefined {
  if (typeof args.command !== 'string' || !args.command.trim()) return 'A non-empty command is required.'
  if (args.cwd !== undefined && typeof args.cwd !== 'string') return 'cwd must be a string.'
  if (args.label !== undefined && typeof args.label !== 'string') return 'label must be a string.'
  if (args.timeoutMs !== undefined && (typeof args.timeoutMs !== 'number' || !Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0 || args.timeoutMs > 2_147_483_647)) {
    return 'timeoutMs must be a positive finite number no greater than 2147483647.'
  }
}

/** The callback survives the turn; app restart recovery reports interrupted jobs as orphaned. */
export function runDeferredJob(options: DeferredJobOptions, args: Record<string, unknown>): { success: boolean; result?: string; error?: string } {
  const MAX_OUTPUT_CHARS = 8_000
  const error = deferredJobValidationError(args)
  if (error) return { success: false, error }
  const command = (args.command as string).trim()
  const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim() : command.slice(0, 80)
  const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : options.cwd
  const timeoutMs = args.timeoutMs as number | undefined

  const triggerRef = randomUUID()
  const child = spawn(command, {
    shell: true,
    cwd,
    detached: process.platform !== 'win32',
    windowsHide: true,
  })

  child.on('error', () => { /* resolution listener is installed below once registered */ })

  let created
  try {
    created = createDeferredCallback({
      conversationId: options.conversationId,
      triggerKind: 'process',
      triggerRef,
      label,
      pid: child.pid ?? null,
      projectId: options.projectId ?? null,
      agentId: options.agentId ?? null,
      chainDepth: options.chainDepth ?? 0,
      // The command timeout below must not also expire its notification binding:
      // process termination happens after that deadline and would drop the result.
      // Keep the callback's normal expiry so it can deliver a timeout follow-up.
    })
  } catch (error) {
    // No binding means no one will ever hear this process finish — leaving it running would
    // be a silent leaked job, so it must die with the rejected request.
    killProcessTree(child)
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }

  let output = ''
  const append = (chunk: Buffer) => {
    output += chunk.toString('utf8')
    if (output.length > MAX_OUTPUT_CHARS) output = output.slice(-MAX_OUTPUT_CHARS)
  }
  child.stdout?.on('data', append)
  child.stderr?.on('data', append)

  let timedOut = false
  const timer = timeoutMs
    ? setTimeout(() => {
        timedOut = true
        killProcessTree(child)
      }, timeoutMs)
    : null

  let reported = false
  const reportResolutionFailure = (): void => {
    /* the child has already exited; a failure to reach the resolver must not surface here */
  }

  child.on('close', (code) => {
    if (reported) return
    reported = true
    if (timer) clearTimeout(timer)
    const status: 'success' | 'failure' | 'timeout' = timedOut ? 'timeout' : code === 0 ? 'success' : 'failure'
    void resolveDeferredCallback('process', triggerRef, {
      status,
      exitCode: code ?? null,
      detail: output.trim() || undefined,
    }).catch(reportResolutionFailure)
  })

  child.on('error', (error) => {
    if (reported) return
    reported = true
    if (timer) clearTimeout(timer)
    void resolveDeferredCallback('process', triggerRef, {
      status: 'failure',
      exitCode: null,
      detail: error.message,
    }).catch(reportResolutionFailure)
  })

  return {
    success: true,
    result:
      `Started "${label}" (pid ${child.pid ?? 'unknown'}), tracked as ${created.id}. I'll post the result ` +
      'into this conversation when it exits. After an app restart, interrupted jobs are reported as orphaned, without an exit status. ' +
      'Continue with other work; do not wait on this.',
  }
}
