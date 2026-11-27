import { describe, expect, it } from 'vitest'
import { runToolHooks } from '../tool-hooks'
import { normalizeToolHooks, type ToolHookConfig, type ToolHookEvent } from '../../shared/tool-hooks'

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

  it('times out hooks and bounds captured output', async () => {
    const timeout = await run([hook('setInterval(()=>{},1000)', { timeoutMs: 50 })])
    expect(timeout.allowed).toBe(false)
    expect(timeout.diagnostics[0]).toContain('Timed out after 50ms')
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
