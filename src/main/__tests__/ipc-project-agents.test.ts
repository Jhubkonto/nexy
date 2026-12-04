import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'

// Project agent membership is verified through rows in a migrated database, not through
// which SQL strings the handler prepared.
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, dialog: {}, app: { getPath: () => '' } }))
vi.mock('../database', () => ({
  getDatabase: () => {
    if (!state.db) throw new Error('DB not initialized')
    return state.db
  },
}))
vi.mock('../ws-server', () => ({ broadcastToMobile: vi.fn() }))
vi.mock('../safe-handle', () => ({
  safeHandle: (channel: string, handler: (...args: unknown[]) => unknown) => {
    state.handlers.set(channel, async (...args: unknown[]) => {
      try {
        return await handler(...args)
      } catch (err) {
        return { error: err instanceof Error ? err.message : 'Unknown error' }
      }
    })
  },
}))

import { registerProjectAgentHandlers } from '../project-handlers'

type MemberRow = { agent_id: string; is_primary: number; sort_order: number }

function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`No handler registered for "${channel}"`)
  return Promise.resolve(handler({}, ...args))
}

function members(projectId: string): MemberRow[] {
  return state.db!
    .prepare('SELECT agent_id, is_primary, sort_order FROM project_agents WHERE project_id = ? ORDER BY agent_id')
    .all(projectId) as MemberRow[]
}

function addAgent(id: string, name: string, icon = '🤖'): void {
  state.db!.prepare('INSERT INTO agents (id, config_json) VALUES (?, ?)').run(id, JSON.stringify({ name, icon }))
}

describe('project agent membership IPC handlers', () => {
  beforeEach(() => {
    state.handlers.clear()
    state.db = new Database(':memory:')
    state.db.pragma('foreign_keys = ON')
    initializeBaseSchema(state.db)
    runMigrations(state.db)
    state.db.prepare("INSERT INTO projects (id, name) VALUES ('proj-1', 'One'), ('proj-2', 'Two')").run()
    addAgent('agent-a', 'Alpha', 'A')
    addAgent('agent-b', 'Bravo', 'B')
    addAgent('agent-c', 'Charlie', 'C')
    registerProjectAgentHandlers()
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
  })

  it('adds members idempotently and lists them with names, icons and insertion order', async () => {
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValueOnce(1000)
    expect(await invoke('project:add-agent', 'proj-1', 'agent-b')).toBe(true)
    now.mockReturnValueOnce(2000)
    expect(await invoke('project:add-agent', 'proj-1', 'agent-a')).toBe(true)
    now.mockReturnValueOnce(3000)
    expect(await invoke('project:add-agent', 'proj-1', 'agent-b')).toBe(true)
    now.mockRestore()

    expect(await invoke('project:list-agents', 'proj-1')).toEqual([
      { agentId: 'agent-b', agentName: 'Bravo', agentIcon: 'B', isPrimary: false, sortOrder: 0 },
      { agentId: 'agent-a', agentName: 'Alpha', agentIcon: 'A', isPrimary: false, sortOrder: 0 },
    ])
    expect(await invoke('project:list-agents', 'proj-2')).toEqual([])
  })

  it('rejects membership for an unknown agent without creating a row', async () => {
    const result = await invoke('project:add-agent', 'proj-1', 'agent-missing')
    expect(result).toEqual({ error: expect.stringMatching(/FOREIGN KEY/i) })
    expect(members('proj-1')).toEqual([])
  })

  it('removes only the requested membership in the requested project', async () => {
    await invoke('project:add-agent', 'proj-1', 'agent-a')
    await invoke('project:add-agent', 'proj-1', 'agent-b')
    await invoke('project:add-agent', 'proj-2', 'agent-a')

    expect(await invoke('project:remove-agent', 'proj-1', 'agent-a')).toBe(true)

    expect(members('proj-1').map((row) => row.agent_id)).toEqual(['agent-b'])
    expect(members('proj-2').map((row) => row.agent_id)).toEqual(['agent-a'])
  })

  it('keeps exactly one primary per project and leaves other projects untouched', async () => {
    for (const id of ['agent-a', 'agent-b', 'agent-c']) await invoke('project:add-agent', 'proj-1', id)
    await invoke('project:add-agent', 'proj-2', 'agent-a')
    await invoke('project:set-primary-agent', 'proj-2', 'agent-a')

    expect(await invoke('project:set-primary-agent', 'proj-1', 'agent-b')).toBe(true)
    expect(await invoke('project:set-primary-agent', 'proj-1', 'agent-c')).toBe(true)

    expect(members('proj-1').map((row) => [row.agent_id, row.is_primary])).toEqual([
      ['agent-a', 0],
      ['agent-b', 0],
      ['agent-c', 1],
    ])
    expect(members('proj-2')).toEqual([{ agent_id: 'agent-a', is_primary: 1, sort_order: 0 }])
  })

  it('persists the requested order and lists members in that order', async () => {
    for (const id of ['agent-a', 'agent-b', 'agent-c']) await invoke('project:add-agent', 'proj-1', id)

    expect(await invoke('project:reorder-agents', 'proj-1', ['agent-c', 'agent-a', 'agent-b'])).toBe(true)

    const listed = (await invoke('project:list-agents', 'proj-1')) as { agentId: string; sortOrder: number }[]
    expect(listed.map((row) => [row.agentId, row.sortOrder])).toEqual([
      ['agent-c', 0],
      ['agent-a', 1],
      ['agent-b', 2],
    ])
  })

  it('cascades membership removal when the agent is deleted', async () => {
    await invoke('project:add-agent', 'proj-1', 'agent-a')
    state.db!.prepare("DELETE FROM agents WHERE id = 'agent-a'").run()
    expect(await invoke('project:list-agents', 'proj-1')).toEqual([])
  })
})
