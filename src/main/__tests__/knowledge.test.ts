import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'

// Knowledge registrations live in a migrated database and file access uses real files, so the
// per-agent authorization check is exercised with the agent id actually bound in SQL.
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  inferProjectAuditTarget: vi.fn(),
  recordProjectAuditChange: vi.fn(),
}))

vi.mock('../database', () => ({
  getDatabase: () => {
    if (!state.db) throw new Error('DB not initialized')
    return state.db
  },
}))
vi.mock('../safe-handle', () => ({
  safeHandle: (channel: string, handler: (...args: unknown[]) => unknown) => state.handlers.set(channel, handler),
}))
vi.mock('../project-audit', () => ({
  inferProjectAuditTarget: state.inferProjectAuditTarget,
  recordProjectAuditChange: state.recordProjectAuditChange,
}))

import { registerKnowledgeHandlers } from '../knowledge'

let dir = ''

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`No handler for channel: ${channel}`)
  return handler({}, ...args)
}

function rows(agentId: string): { file_path: string; inject_mode: string; sort_order: number }[] {
  return state.db!.prepare('SELECT file_path, inject_mode, sort_order FROM agent_knowledge_files WHERE agent_id = ? ORDER BY sort_order')
    .all(agentId) as { file_path: string; inject_mode: string; sort_order: number }[]
}

describe('Knowledge IPC handlers', () => {
  beforeEach(() => {
    state.handlers.clear()
    state.inferProjectAuditTarget.mockReset().mockReturnValue(null)
    state.recordProjectAuditChange.mockReset()
    state.db = new Database(':memory:')
    state.db.pragma('foreign_keys = ON')
    initializeBaseSchema(state.db)
    runMigrations(state.db)
    state.db.prepare("INSERT INTO agents (id, config_json) VALUES ('agent-1', '{}'), ('agent-2', '{}')").run()
    dir = mkdtempSync(path.join(tmpdir(), 'nexy-knowledge-'))
    registerKnowledgeHandlers()
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
    rmSync(dir, { recursive: true, force: true })
  })

  it('appends files per agent in sort order and defaults to always-injected', async () => {
    const first = await invoke('agent:add-knowledge-file', 'agent-1', '/docs/a.md')
    await invoke('agent:add-knowledge-file', 'agent-2', '/docs/other.md', 'on-demand')
    await invoke('agent:add-knowledge-file', 'agent-1', '/docs/b.md', 'on-demand')

    expect(first).toMatchObject({ agent_id: 'agent-1', file_path: '/docs/a.md', inject_mode: 'always', sort_order: 0 })
    expect(rows('agent-1')).toEqual([
      { file_path: '/docs/a.md', inject_mode: 'always', sort_order: 0 },
      { file_path: '/docs/b.md', inject_mode: 'on-demand', sort_order: 1 },
    ])
    const listed = await invoke('agent:list-knowledge-files', 'agent-2')
    expect(listed.map((row: { file_path: string }) => row.file_path)).toEqual(['/docs/other.md'])
  })

  it('updates the inject mode and removes only the targeted registration', async () => {
    const a = await invoke('agent:add-knowledge-file', 'agent-1', '/docs/a.md')
    await invoke('agent:add-knowledge-file', 'agent-1', '/docs/b.md')

    expect(await invoke('agent:update-knowledge-inject-mode', a.id, 'on-demand')).toBe(true)
    expect(rows('agent-1')[0].inject_mode).toBe('on-demand')

    expect(await invoke('agent:remove-knowledge-file', a.id)).toBe(true)
    expect(rows('agent-1').map((row) => row.file_path)).toEqual(['/docs/b.md'])
  })

  it('reads a registered file and refuses the same path for an agent it is not registered to', async () => {
    const file = path.join(dir, 'notes.md')
    writeFileSync(file, '# File Content')
    await invoke('agent:add-knowledge-file', 'agent-1', file)

    expect(await invoke('fs:read-file', 'agent-1', file)).toBe('# File Content')
    await expect(invoke('fs:read-file', 'agent-2', file)).rejects.toThrow('File not registered for this agent')
    await expect(invoke('fs:read-file', 'agent-1', path.join(dir, 'unregistered.md'))).rejects.toThrow('File not registered for this agent')
  })

  it('reports a registered file that no longer exists on disk', async () => {
    const file = path.join(dir, 'gone.md')
    await invoke('agent:add-knowledge-file', 'agent-1', file)
    await expect(invoke('fs:read-file', 'agent-1', file)).rejects.toThrow(`File not found: ${file}`)
  })

  it('writes only registered files for the owning agent', async () => {
    const file = path.join(dir, 'notes.md')
    writeFileSync(file, 'before')
    await invoke('agent:add-knowledge-file', 'agent-1', file)

    await expect(invoke('fs:write-file', 'agent-2', file, 'intruder')).rejects.toThrow('File not registered for this agent')
    expect(readFileSync(file, 'utf8')).toBe('before')

    expect(await invoke('fs:write-file', 'agent-1', file, '# Updated Content')).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('# Updated Content')

    const unregistered = path.join(dir, 'unregistered.md')
    await expect(invoke('fs:write-file', 'agent-1', unregistered, 'x')).rejects.toThrow('File not registered for this agent')
    expect(existsSync(unregistered)).toBe(false)
  })

  it('records project audit entries for project-scoped knowledge writes with created/modified status', async () => {
    const existing = path.join(dir, 'notes.md')
    const created = path.join(dir, 'new.md')
    writeFileSync(existing, 'before')
    await invoke('agent:add-knowledge-file', 'agent-1', existing)
    await invoke('agent:add-knowledge-file', 'agent-1', created)
    state.inferProjectAuditTarget.mockReturnValue({ projectId: 'proj-1', relativePath: 'docs/notes.md' })

    await invoke('fs:write-file', 'agent-1', existing, 'after')
    await invoke('fs:write-file', 'agent-1', created, 'fresh')

    expect(state.inferProjectAuditTarget).toHaveBeenCalledWith(existing)
    expect(state.recordProjectAuditChange.mock.calls.map(([change]) => change)).toEqual([
      expect.objectContaining({ projectId: 'proj-1', agentId: 'agent-1', title: 'Knowledge file update', source: 'manual-apply', status: 'modified', lastOperation: 'write' }),
      expect.objectContaining({ projectId: 'proj-1', agentId: 'agent-1', status: 'created', lastOperation: 'create' }),
    ])
  })

  it('does not record audit entries outside a project', async () => {
    const file = path.join(dir, 'notes.md')
    await invoke('agent:add-knowledge-file', 'agent-1', file)
    await invoke('fs:write-file', 'agent-1', file, 'x')
    expect(state.recordProjectAuditChange).not.toHaveBeenCalled()
  })
})
