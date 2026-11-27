import { spawn } from 'child_process'
import { normalizeToolHooks, type ToolHookConfig, type ToolHookEvent } from '../shared/tool-hooks'
import { killProcessTree } from './process-tree'

export interface ToolHookContext {
  hooks: ToolHookConfig[]
  cwd: string
  projectId: string | null
  agentId: string | null
}

function runHook(hook: ToolHookConfig, cwd: string, event: ToolHookEvent): Promise<{ success: boolean; detail: string }> {
  return new Promise((resolve) => {
    let output = ''
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (success: boolean, detail: string) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ success, detail: `${detail}${output ? `\n${output}` : ''}` })
    }
    try {
      const child = spawn(hook.command, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32' })
      const append = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-8_000) }
      child.stdout?.on('data', append)
      child.stderr?.on('data', append)
      child.on('error', (error) => finish(false, error.message))
      child.on('close', (code) => finish(code === 0, `Exit code: ${code}`))
      child.stdin?.on('error', (error) => {
        killProcessTree(child)
        finish(false, `Could not deliver hook event: ${error.message}`)
      })
      timer = setTimeout(() => {
        killProcessTree(child)
        finish(false, `Timed out after ${hook.timeoutMs ?? 10_000}ms`)
      }, hook.timeoutMs ?? 10_000)
      child.stdin?.end(JSON.stringify(event) + '\n')
    } catch (error) {
      finish(false, error instanceof Error ? error.message : String(error))
    }
  })
}

/** Hooks run outside the model tool registry and cannot alter a call or grant permission. */
export async function runToolHooks(context: ToolHookContext, event: ToolHookEvent): Promise<{ allowed: boolean; diagnostics: string[] }> {
  const diagnostics: string[] = []
  for (const hook of normalizeToolHooks(context.hooks)) {
    if (!hook.enabled || hook.event !== event.event || (hook.toolName !== '*' && hook.toolName !== event.toolName)) continue
    const result = await runHook(hook, context.cwd, event)
    diagnostics.push(`[${event.event} hook ${result.success ? 'passed' : 'failed'}: ${hook.command}]\n${result.detail}`)
    if (!result.success && event.event === 'PreToolUse') return { allowed: false, diagnostics }
  }
  return { allowed: true, diagnostics }
}
