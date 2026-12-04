import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'

// Agent CRUD is verified through rows in a migrated database and real files in a temporary
// directory, so deletions, cascades and persisted configuration are observable outcomes.
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  drainPendingApprovals: vi.fn(),
  broadcastToMobile: vi.fn(),
}))

vi.mock('electron', () => ({ dialog: state.dialog, BrowserWindow: { getAllWindows: () => [{}] } }))
vi.mock('../database', () => ({
  getDatabase: () => {
    if (!state.db) throw new Error('DB not initialized')
    return state.db
  },
}))
vi.mock('../safe-handle', () => ({
  safeHandle: (channel: string, handler: (...args: unknown[]) => unknown) => state.handlers.set(channel, handler),
}))
vi.mock('../ws-server', () => ({ broadcastToMobile: state.broadcastToMobile, isMobileInForeground: () => false }))
vi.mock('../tools', () => ({ drainPendingApprovals: state.drainPendingApprovals, registerToolHandlers: vi.fn(), requestApproval: vi.fn() }))

import { getAgentConfig, registerAgentHandlers } from '../agents'

const DISABLED_TOOL = { enabled: false, approval: 'always-ask', instructions: '' }
let dir = ''

function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return Promise.resolve(handler({}, ...args))
}

function storedConfig(id: string): Record<string, unknown> | undefined {
  const row = state.db!.prepare('SELECT config_json FROM agents WHERE id = ?').get(id) as { config_json: string } | undefined
  return row && JSON.parse(row.config_json)
}

function insertAgent(id: string, config: Record<string, unknown>, createdAt = 10_000): void {
  state.db!.prepare('INSERT INTO agents (id, config_json, is_default, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
    .run(id, JSON.stringify(config), createdAt, createdAt)
}

describe('Agents IPC handlers', () => {
  beforeEach(() => {
    state.handlers.clear()
    state.dialog.showSaveDialog.mockReset()
    state.dialog.showOpenDialog.mockReset()
    state.drainPendingApprovals.mockReset()
    state.broadcastToMobile.mockReset()
    state.db = new Database(':memory:')
    state.db.pragma('foreign_keys = ON')
    initializeBaseSchema(state.db)
    runMigrations(state.db)
    dir = mkdtempSync(path.join(tmpdir(), 'nexy-agents-'))
    registerAgentHandlers()
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
    rmSync(dir, { recursive: true, force: true })
  })

  it('seeds default agents once and lists them with normalized tool settings', async () => {
    const defaults = state.db!.prepare('SELECT COUNT(*) AS n FROM agents WHERE is_default = 1').get() as { n: number }
    expect(defaults.n).toBeGreaterThan(0)
    registerAgentHandlers()
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM agents WHERE is_default = 1').get()).toEqual(defaults)

    insertAgent('legacy', { name: 'Legacy', tools: { fileEdit: true } }, Number.MAX_SAFE_INTEGER)
    const listed = await invoke('agent:list')
    expect(listed).toHaveLength(defaults.n + 1)
    expect(listed.slice(0, -1).every((agent: { isDefault: boolean }) => agent.isDefault)).toBe(true)
    expect(listed.at(-1)).toMatchObject({
      id: 'legacy',
      isDefault: false,
      tools: { fileEdit: { enabled: true, approval: 'always-ask', instructions: '' }, terminal: DISABLED_TOOL, webFetch: DISABLED_TOOL },
    })
  })

  it('creates an agent and registers an on-demand scratchpad in its root directory', async () => {
    const created = await invoke('agent:create', { name: 'Release Manager', icon: 'R', rootDirectory: dir })

    expect(created).toMatchObject({ name: 'Release Manager', isDefault: false })
    expect(storedConfig(created.id)).toEqual({ name: 'Release Manager', icon: 'R', rootDirectory: dir })
    const scratchpad = path.join(dir, 'release-manager-scratchpad.md')
    expect(readFileSync(scratchpad, 'utf8')).toContain('# Release Manager Scratchpad')
    expect(state.db!.prepare('SELECT file_path, inject_mode FROM agent_knowledge_files WHERE agent_id = ?').all(created.id))
      .toEqual([{ file_path: scratchpad, inject_mode: 'on-demand' }])
  })

  it('keeps an existing scratchpad file instead of overwriting it', async () => {
    const scratchpad = path.join(dir, 'notes-scratchpad.md')
    writeFileSync(scratchpad, 'keep me')
    await invoke('agent:create', { name: 'Notes', rootDirectory: dir })
    expect(readFileSync(scratchpad, 'utf8')).toBe('keep me')
  })

  it('updates only the target agent and drains approvals when full auto-approve turns on', async () => {
    insertAgent('agent-a', { name: 'A' })
    insertAgent('agent-b', { name: 'B' })

    await invoke('agent:update', 'agent-a', { name: 'A2', fullAutoApprove: true })

    expect(storedConfig('agent-a')).toEqual({ name: 'A2', fullAutoApprove: true })
    expect(storedConfig('agent-b')).toEqual({ name: 'B' })
    expect(state.drainPendingApprovals).toHaveBeenCalledExactlyOnceWith('agent-a')
    expect(state.broadcastToMobile).toHaveBeenCalledExactlyOnceWith({ event: 'agent:full-auto-approve-on', data: { agentId: 'agent-a' } })

    // Saving again while already in full auto must not re-drain or re-announce.
    state.broadcastToMobile.mockClear()
    await invoke('agent:update', 'agent-a', { name: 'A3', fullAutoApprove: true })
    expect(state.drainPendingApprovals).toHaveBeenCalledOnce()
    expect(state.broadcastToMobile).not.toHaveBeenCalled()

    await invoke('agent:update', 'agent-a', { name: 'A2', fullAutoApprove: false })
    expect(state.drainPendingApprovals).toHaveBeenCalledOnce()
    expect(state.broadcastToMobile).toHaveBeenCalledExactlyOnceWith({ event: 'agent:full-auto-approve-off', data: { agentId: 'agent-a' } })
  })

  it('reports deletion impact without changing anything', async () => {
    insertAgent('agent-a', { name: 'A' })
    state.db!.prepare("INSERT INTO projects (id, name) VALUES ('proj-1', 'One')").run()
    state.db!.prepare("INSERT INTO project_agents (project_id, agent_id, is_primary, sort_order, added_at) VALUES ('proj-1', 'agent-a', 1, 0, 1)").run()
    state.db!.prepare("INSERT INTO conversations (id, title, agent_id) VALUES ('c1', 'x', 'agent-a'), ('c2', 'y', 'agent-a'), ('c3', 'z', NULL)").run()

    expect(await invoke('agent:delete-preflight', 'agent-a')).toEqual({
      affectedProjects: [{ id: 'proj-1', name: 'One', is_primary: 1 }],
      affectedConvCount: 2,
    })
    expect(storedConfig('agent-a')).toEqual({ name: 'A' })
    expect(state.db!.prepare("SELECT COUNT(*) AS n FROM conversations WHERE agent_id = 'agent-a'").get()).toEqual({ n: 2 })
  })

  it('deletes the agent, unbinds its conversations, removes memberships and keeps other agents', async () => {
    insertAgent('agent-a', { name: 'A' })
    insertAgent('agent-b', { name: 'B' })
    state.db!.prepare("INSERT INTO projects (id, name) VALUES ('proj-1', 'One')").run()
    state.db!.prepare("INSERT INTO project_agents (project_id, agent_id, is_primary, sort_order, added_at) VALUES ('proj-1', 'agent-a', 1, 0, 1), ('proj-1', 'agent-b', 0, 1, 1)").run()
    state.db!.prepare("INSERT INTO conversations (id, title, agent_id) VALUES ('c1', 'x', 'agent-a'), ('c2', 'y', 'agent-b')").run()

    expect(await invoke('agent:delete', 'agent-a')).toEqual({
      success: true,
      affectedProjects: [{ id: 'proj-1', name: 'One', is_primary: 1 }],
      affectedConvCount: 1,
    })

    expect(storedConfig('agent-a')).toBeUndefined()
    expect(storedConfig('agent-b')).toEqual({ name: 'B' })
    expect(state.db!.prepare('SELECT id, agent_id FROM conversations ORDER BY id').all())
      .toEqual([{ id: 'c1', agent_id: null }, { id: 'c2', agent_id: 'agent-b' }])
    expect(state.db!.prepare('SELECT agent_id FROM project_agents').all()).toEqual([{ agent_id: 'agent-b' }])
  })

  it('deletes default agents and treats an unknown agent as an empty, successful deletion', async () => {
    const defaultId = (state.db!.prepare('SELECT id FROM agents WHERE is_default = 1 LIMIT 1').get() as { id: string }).id
    expect(await invoke('agent:delete', defaultId)).toMatchObject({ success: true })
    expect(storedConfig(defaultId)).toBeUndefined()
    expect(await invoke('agent:delete', 'missing')).toEqual({ success: true, affectedProjects: [], affectedConvCount: 0 })
  })

  it('duplicates an agent as a new non-default copy and returns null for an unknown id', async () => {
    insertAgent('agent-a', { name: 'Writer', icon: 'W' })

    const copy = await invoke('agent:duplicate', 'agent-a')

    expect(copy).toMatchObject({ name: 'Writer (copy)', icon: 'W', isDefault: false })
    expect(copy.id).not.toBe('agent-a')
    expect(storedConfig(copy.id)).toEqual({ name: 'Writer (copy)', icon: 'W' })
    expect(storedConfig('agent-a')).toEqual({ name: 'Writer', icon: 'W' })
    expect(await invoke('agent:duplicate', 'missing')).toBeNull()
  })

  it('exports the stored configuration to the chosen file and honours cancellation', async () => {
    insertAgent('agent-a', { name: 'My Agent!', icon: 'M' })
    const target = path.join(dir, 'export.json')
    state.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })

    expect(await invoke('agent:export', 'agent-a')).toBe(true)
    expect(state.dialog.showSaveDialog).toHaveBeenCalledWith({}, expect.objectContaining({ defaultPath: 'my-agent-.json' }))
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ name: 'My Agent!', icon: 'M' })

    state.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true })
    expect(await invoke('agent:export', 'agent-a')).toBe(false)
    expect(await invoke('agent:export', 'missing')).toBe(false)
  })

  it('imports a valid file with defaults applied and persists it', async () => {
    const source = path.join(dir, 'import.json')
    writeFileSync(source, JSON.stringify({ name: 'Imported', systemPrompt: 'Be brief.', tools: { terminal: { enabled: true, approval: 'auto' } } }))
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })

    const imported = await invoke('agent:import')

    expect(imported).toMatchObject({
      name: 'Imported',
      icon: '🤖',
      systemPrompt: 'Be brief.',
      temperature: 0.7,
      maxTokens: 4096,
      isDefault: false,
      tools: { fileEdit: DISABLED_TOOL, terminal: { enabled: true, approval: 'auto', instructions: '' }, webFetch: DISABLED_TOOL },
    })
    expect(storedConfig(imported.id)).toMatchObject({ name: 'Imported', systemPrompt: 'Be brief.' })
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['a file without a name', JSON.stringify({ icon: 'x' })],
  ])('rejects %s without creating an agent', async (_label, content) => {
    const source = path.join(dir, 'bad.json')
    writeFileSync(source, content)
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
    const before = state.db!.prepare('SELECT COUNT(*) AS n FROM agents').get()

    expect(await invoke('agent:import')).toBeNull()
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual(before)
  })

  it('returns null when the import dialog is cancelled', async () => {
    state.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await invoke('agent:import')).toBeNull()
  })

  it('getAgentConfig returns normalized tools for a stored agent and null for an unknown one', () => {
    insertAgent('agent-a', { name: 'A', tools: { webFetch: true } })
    expect(getAgentConfig('agent-a')).toMatchObject({
      name: 'A',
      tools: { fileEdit: DISABLED_TOOL, terminal: DISABLED_TOOL, webFetch: { enabled: true, approval: 'always-ask', instructions: '' } },
    })
    expect(getAgentConfig('missing')).toBeNull()
    expect(existsSync(dir)).toBe(true)
  })
})
