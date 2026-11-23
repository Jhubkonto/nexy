import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { readNexyHelp, listProjectDirectory, NEXY_ORIENTATION } from '../context-retrieval'
import { acquireContextMcpBridge, startContextMcpBridge } from '../context-mcp-bridge'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('context retrieval', () => {
  it('provides compact orientation, topic discovery and full help on demand', () => {
    expect(NEXY_ORIENTATION.length).toBeLessThan(400)
    expect(readNexyHelp('')).toContain('Agents, projects, and knowledge')
    expect(readNexyHelp('artifacts')).toContain('## Artifacts and automation')
    expect(readNexyHelp('artifacts')).not.toContain('## Android companion app')
    expect(readNexyHelp('missing-topic')).toContain('Available help topics')
  })

  it('browses bounded pages and depths across sources, rejects traversal and invalid arguments', () => {
    const root = mkdtempSync(join(process.cwd(), '.test-context-'))
    roots.push(root)
    mkdirSync(join(root, 'nested'))
    writeFileSync(join(root, 'a.txt'), 'a')
    writeFileSync(join(root, 'b.txt'), 'b')
    writeFileSync(join(root, 'nested', 'c.txt'), 'c')
    expect(listProjectDirectory([root], '.', 1, 0, 2)).toContain('Next offset: 2')
    expect(listProjectDirectory([root], '.', 1, 2, 2)).toContain('nested/')
    expect(listProjectDirectory([root], '.', 1)).not.toContain('nested/c.txt')
    expect(listProjectDirectory([root], '.', 2)).toContain('nested/c.txt')
    expect(listProjectDirectory([root], join(root, 'nested'))).toContain('c.txt')
    expect(() => listProjectDirectory([root], '..')).toThrow('outside')
    expect(() => listProjectDirectory([root], '.', 50)).toThrow('depth')
    expect(() => listProjectDirectory([root], '.', 1, 0, 10000)).toThrow('limit')
  })

  it('exposes only the selected read-only tools through the CLI stdio bridge', async () => {
    const bridge = await startContextMcpBridge([{ type: 'function', function: {
      name: 'read_nexy_help', description: 'Read help', parameters: { type: 'object', properties: { topic: { type: 'string' } } },
    } }], new Map([['read_nexy_help', async (args) => ({ success: true, result: readNexyHelp(String(args.topic ?? '')) })]]))
    const client = new Client({ name: 'context-test', version: '1' })
    const transport = new StdioClientTransport({ command: bridge.server.command, args: bridge.server.args, env: { ...process.env, ...bridge.server.env } as Record<string, string>, stderr: 'pipe' })
    try {
      await client.connect(transport)
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['read_nexy_help'])
      const result = await client.callTool({ name: 'read_nexy_help', arguments: { topic: 'Android' } })
      expect(JSON.stringify(result)).toContain('Android companion app')
      expect(bridge.allowedTools).toEqual(['mcp__nexy_context__read_nexy_help'])
      const denied = await client.callTool({ name: 'write_project_file', arguments: {} })
      expect(denied.isError).toBe(true)
    } finally { await client.close(); bridge.close() }
  })
  it('keeps the Hermes endpoint stable across turns and refreshes schemas and handlers', async () => {
    vi.useFakeTimers()
    const definitions = [{ type: 'function' as const, function: { name: 'read_nexy_help', description: 'Help', parameters: { type: 'object' } } }]
    const first = await acquireContextMcpBridge(definitions, new Map(), 'context-session-test')
    const descriptor = JSON.stringify(first.server)
    first.close()
    const second = await acquireContextMcpBridge(definitions, new Map(), 'context-session-test')
    expect(JSON.stringify(second.server)).toBe(descriptor)
    const changed = await acquireContextMcpBridge([{ ...definitions[0], function: { ...definitions[0].function, description: 'Updated help' } }], new Map(), 'context-session-test')
    expect(JSON.stringify(changed.server)).not.toBe(descriptor)
    changed.close()
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    vi.useRealTimers()
  })

})
