import { describe, expect, it } from 'vitest'
import { runToolHooks } from '../tool-hooks'
import { normalizeToolHooks, type ToolHookConfig, type ToolHookEvent } from '../../shared/tool-hooks'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

function command(code: string): string {
  return `"${process.execPath}" -e "eval(Buffer.from('${Buffer.from(code).toString('base64')}','base64').toString())"`
}
const event: ToolHookEvent = { version: 1, event: 'PreToolUse', toolCallId: 'call-1', conversationId: 'conv',
  projectId: 'project', agentId: 'agent', toolName: 'read_project_file', arguments: { path: 'a.txt' } }
function hook(code: string, patch: Partial<ToolHookConfig> = {}): ToolHookConfig {
  return { enabled: true, event: 'PreToolUse', toolName: '*', command: command(code), ...patch }
}
function run(hooks: ToolHookConfig[], payload = event, cwd = process.cwd()) {
  return runToolHooks({ hooks, cwd, projectId: 'project', agentId: 'agent' }, payload)
}

describe('tool hook commands', () => {
  it('delivers the versioned JSON event on stdin from the project root', async () => {
    const result = await run([hook("let input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',()=>{console.log(input);console.log(process.cwd())})")])
    expect(result.allowed).toBe(true)
    expect(result.diagnostics.join()).toContain(JSON.stringify(event))
    expect(result.diagnostics.join()).toContain(process.cwd())
  })

  it('matches exact registered names and wildcard hooks in order, skipping disabled and other events', async () => {
    const result = await run([
      hook('process.exit(8)', { enabled: false }), hook('process.exit(8)', { toolName: 'other' }),
      hook('process.exit(8)', { event: 'PostToolUse' }),
      hook("console.log('first')", { toolName: event.toolName }), hook("console.log('second')"),
    ])
    expect(result.allowed).toBe(true)
    expect(result.diagnostics).toHaveLength(2)
    expect(result.diagnostics[0]).toContain('\nfirst')
    expect(result.diagnostics[1]).toContain('\nsecond')
  })

  it('blocks on pre-hook failure and stops running remaining hooks', async () => {
    const result = await run([hook('process.exit(3)'), hook("console.log('never')")])
    expect(result.allowed).toBe(false)
    expect(result.diagnostics).toHaveLength(1)
    expect(result.diagnostics[0]).toContain('Exit code: 3')
  })

  it('reports post-hook failures and continues subsequent post hooks', async () => {
    const result = await run([hook('process.exit(3)', { event: 'PostToolUse' }), hook("console.log('after')", { event: 'PostToolUse' })],
      { ...event, event: 'PostToolUse', success: true, result: 'saved' })
    expect(result.allowed).toBe(true)
    expect(result.diagnostics).toHaveLength(2)
    expect(result.diagnostics[0]).toContain('failed')
    expect(result.diagnostics[1]).toContain('\nafter')
  })

  it('terminates the hook and its descendant on timeout', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexy-hook-timeout-'))
    const pidFile = join(directory, 'pids.json')
    let pids: number[] = []
    // Both processes remain alive until killed. The descendant announces readiness,
    // so the PID fixture proves the timeout exercised real work, not just shell startup.
    const code = `const {spawn}=require('node:child_process');
      const child=spawn(process.execPath,['-e',"process.stdout.write('ready');setInterval(()=>{},1000)"],{windowsHide:true});
      child.stdout.once('data',()=>require('node:fs').writeFileSync(${JSON.stringify(pidFile)},JSON.stringify([process.pid,child.pid])));
      process.stdin.resume();setInterval(()=>{},1000)`
    try {
      const timeout = await run([hook(code, { timeoutMs: 2000 })])
      pids = JSON.parse(readFileSync(pidFile, 'utf8'))
      expect(pids).toHaveLength(2)
      expect(pids.every((pid) => Number.isInteger(pid) && pid > 0)).toBe(true)
      expect(timeout.allowed).toBe(false)
      expect(timeout.diagnostics[0]).toContain('Timed out after 2000ms')
      await expect.poll(() => pids.filter(alive), { timeout: 5000 }).toEqual([])
    } finally {
      // Independent cleanup still works if production tree termination regresses.
      try { pids = JSON.parse(readFileSync(pidFile, 'utf8')) } catch { /* setup may have failed */ }
      for (const pid of pids.reverse()) {
        if (alive(pid)) process.kill(pid, 'SIGKILL')
      }
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('bounds captured output', async () => {
    const output = await run([hook("console.log('x'.repeat(25000))")])
    expect(output.diagnostics[0].length).toBeLessThan(8500)
    expect(output.diagnostics[0]).toContain('xxx')
  })

  it('fails closed if a command cannot launch from the project root', async () => {
    const result = await run([hook('process.exit(0)')], event, 'Z:/missing-nexy-hook-directory')
    expect(result.allowed).toBe(false)
    expect(result.diagnostics[0]).toContain('failed')
  })

  it('normalizes old or malformed configuration and clamps timeouts', () => {
    expect(normalizeToolHooks(null)).toEqual([])
    expect(normalizeToolHooks([{}, { event: 'Bad' }])).toEqual([])
    expect(normalizeToolHooks([hook('', { timeoutMs: 100000 }), hook('', { timeoutMs: NaN })]).map((item) => item.timeoutMs)).toEqual([60000, 10000])
  })
})
