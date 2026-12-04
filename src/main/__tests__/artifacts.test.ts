import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'

// Artifact handlers are verified through rows in a migrated database and files in a temporary
// storage root, rather than by inspecting which SQL strings were prepared.
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(),
  exportArtifactVersion: vi.fn(),
  broadcastToMobile: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (name: string) => `/fixture/${name}` },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: state.showOpenDialog },
  shell: { showItemInFolder: vi.fn() },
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
vi.mock('../artifact-export', () => ({ exportArtifactVersion: state.exportArtifactVersion }))
vi.mock('../ws-server', () => ({ broadcastToMobile: state.broadcastToMobile }))

import { registerArtifactHandlers, saveFinalizedPlanArtifact } from '../artifacts'

let storageRoot = ''

function invoke(channel: string, ...args: unknown[]): any {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`No handler for ${channel}`)
  return handler({}, ...args)
}

function insertArtifact(id: string, projectId: string | null, updatedAt: number, title = id): void {
  state.db!.prepare(
    `INSERT INTO artifacts (id, project_id, title, kind, description, storage_root, current_version_id, status, created_at, updated_at)
     VALUES (?, ?, ?, 'document', '', ?, NULL, 'ready', ?, ?)`,
  ).run(id, projectId, title, storageRoot, updatedAt, updatedAt)
}

function insertVersion(id: string, artifactId: string, versionNumber: number): void {
  state.db!.prepare(
    `INSERT INTO artifact_versions (id, artifact_id, version_number, title, notes, spec_json, manifest_json, source_conversation_id, source_message_id, created_at)
     VALUES (?, ?, ?, 'Version', '', NULL, '{}', NULL, NULL, 1)`,
  ).run(id, artifactId, versionNumber)
}

beforeEach(() => {
  state.handlers.clear()
  state.showOpenDialog.mockReset().mockResolvedValue({ canceled: false, filePaths: ['/chosen'] })
  state.exportArtifactVersion.mockReset().mockImplementation(async (_versionId: string, _format: string, destDir: string) => destDir)
  state.broadcastToMobile.mockReset()
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  initializeBaseSchema(state.db)
  runMigrations(state.db)
  storageRoot = mkdtempSync(path.join(tmpdir(), 'nexy-artifacts-'))
  state.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('artifact_storage_root', ?)").run(storageRoot)
  state.db.prepare("INSERT INTO projects (id, name) VALUES ('proj-1', 'One'), ('proj-2', 'Two')").run()
  registerArtifactHandlers()
})

afterEach(() => {
  state.db?.close()
  state.db = null
  rmSync(storageRoot, { recursive: true, force: true })
})

describe('artifact:download', () => {
  it('asks for a directory and exports into a sanitized title/version folder', async () => {
    insertArtifact('art-1', null, 1, 'Project: Notes?')
    insertVersion('version-3', 'art-1', 3)

    const result = await invoke('artifact:download', 'version-3', 'raw-files')

    expect(state.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({ properties: ['openDirectory', 'createDirectory'] }))
    const expectedDir = path.join('/chosen', 'Project- Notes--v3')
    expect(state.exportArtifactVersion).toHaveBeenCalledExactlyOnceWith('version-3', 'raw-files', expectedDir)
    expect(result).toEqual({ canceled: false, downloadPath: expectedDir })
  })

  it('does not export when directory selection is canceled', async () => {
    insertArtifact('art-1', null, 1)
    insertVersion('version-1', 'art-1', 1)
    state.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })

    await expect(invoke('artifact:download', 'version-1', 'markdown')).resolves.toEqual({ canceled: true })
    expect(state.exportArtifactVersion).not.toHaveBeenCalled()
  })

  it('rejects an unknown version before showing a dialog', async () => {
    await expect(invoke('artifact:download', 'missing', 'markdown')).rejects.toThrow('Version not found')
    expect(state.showOpenDialog).not.toHaveBeenCalled()
  })
})

describe('artifact:move-to-project', () => {
  const projectOf = (id: string) => (state.db!.prepare('SELECT project_id FROM artifacts WHERE id = ?').get(id) as { project_id: string | null }).project_id

  it('moves only the requested artifact into the target project', () => {
    insertArtifact('art-1', 'proj-1', 1)
    insertArtifact('art-2', 'proj-1', 1)

    expect(invoke('artifact:move-to-project', 'art-1', 'proj-2')).toEqual({ ok: true })
    expect(projectOf('art-1')).toBe('proj-2')
    expect(projectOf('art-2')).toBe('proj-1')
  })

  it('detaches the artifact from any project when projectId is null', () => {
    insertArtifact('art-1', 'proj-1', 1)
    expect(invoke('artifact:move-to-project', 'art-1', null)).toEqual({ ok: true })
    expect(projectOf('art-1')).toBeNull()
  })

  it('reports ok: false for a missing artifact', () => {
    expect(invoke('artifact:move-to-project', 'nonexistent', 'proj-1')).toEqual({ ok: false })
  })
})

describe('artifact:list', () => {
  beforeEach(() => {
    insertArtifact('global-old', null, 100)
    insertArtifact('p1-new', 'proj-1', 300)
    insertArtifact('p2', 'proj-2', 200)
    insertArtifact('p1-old', 'proj-1', 50)
  })

  it('lists every artifact, newest first, when no project is given', () => {
    expect(invoke('artifact:list').map((row: { id: string }) => row.id)).toEqual(['p1-new', 'p2', 'global-old', 'p1-old'])
  })

  it('lists only the given project, newest first', () => {
    expect(invoke('artifact:list', 'proj-1').map((row: { id: string }) => row.id)).toEqual(['p1-new', 'p1-old'])
  })

  it('returns an empty array for a project with no artifacts', () => {
    state.db!.prepare("INSERT INTO projects (id, name) VALUES ('proj-3', 'Three')").run()
    expect(invoke('artifact:list', 'proj-3')).toEqual([])
  })
})

describe('artifact:delete', () => {
  it('deletes the artifact with its versions and announces it', () => {
    insertArtifact('art-1', 'proj-1', 1)
    insertArtifact('art-2', 'proj-1', 1)
    insertVersion('v1', 'art-1', 1)

    expect(invoke('artifact:delete', 'art-1')).toEqual({ deleted: true })

    expect(state.db!.prepare('SELECT id FROM artifacts').all()).toEqual([{ id: 'art-2' }])
    expect(state.db!.prepare('SELECT id FROM artifact_versions').all()).toEqual([])
    expect(state.broadcastToMobile).toHaveBeenCalledWith({ event: 'artifact:deleted', data: { id: 'art-1', deleted: true } })
  })

  it('returns deleted: false and announces nothing for a missing artifact', () => {
    expect(invoke('artifact:delete', 'nonexistent')).toEqual({ deleted: false })
    expect(state.broadcastToMobile).not.toHaveBeenCalled()
  })
})

describe('artifact:promote-message', () => {
  beforeEach(() => {
    state.db!.prepare("INSERT INTO conversations (id, title, project_id) VALUES ('conv-1', 'Roadmap chat', 'proj-1'), ('conv-2', 'Other', NULL)").run()
    state.db!.prepare(
      `INSERT INTO messages (id, conversation_id, role, content, timestamp) VALUES
       ('msg-1', 'conv-1', 'assistant', '# Draft Plan' || char(10) || 'Ship it.', 1),
       ('msg-user', 'conv-1', 'user', 'hello', 2)`,
    ).run()
  })

  it('stores the assistant content as version 1 with file, provenance and chat reference', () => {
    const result = invoke('artifact:promote-message', {
      conversationId: 'conv-1',
      messageId: 'msg-1',
      title: 'Plan Export',
      kind: 'plan',
      scope: { type: 'project', projectId: 'proj-1' },
      filePath: 'output.md',
    })

    expect(result).toEqual({ artifactId: expect.any(String), versionId: expect.any(String), title: 'Plan Export' })
    const artifact = state.db!.prepare('SELECT project_id, title, kind, current_version_id FROM artifacts WHERE id = ?').get(result.artifactId)
    expect(artifact).toEqual({ project_id: 'proj-1', title: 'Plan Export', kind: 'plan', current_version_id: result.versionId })
    const version = state.db!.prepare('SELECT version_number, source_conversation_id, source_message_id FROM artifact_versions WHERE id = ?').get(result.versionId)
    expect(version).toEqual({ version_number: 1, source_conversation_id: 'conv-1', source_message_id: 'msg-1' })
    const file = state.db!.prepare('SELECT relative_path, absolute_path, role FROM artifact_files WHERE version_id = ?').get(result.versionId) as { relative_path: string; absolute_path: string; role: string }
    expect(file).toMatchObject({ relative_path: 'output.md', role: 'primary' })
    expect(file.absolute_path.startsWith(storageRoot)).toBe(true)
    expect(readFileSync(file.absolute_path, 'utf8')).toBe('# Draft Plan\nShip it.')
    expect(state.db!.prepare('SELECT conversation_id, message_id, project_id FROM artifact_chat_refs WHERE artifact_id = ?').all(result.artifactId))
      .toEqual([{ conversation_id: 'conv-1', message_id: 'msg-1', project_id: 'proj-1' }])
  })

  it.each([
    ['a user message', { messageId: 'msg-user' }, 'Only assistant messages can be saved as artifacts'],
    ['a message from another conversation', { conversationId: 'conv-2' }, 'Message does not belong to this conversation'],
    ['an unknown message', { messageId: 'missing' }, 'Message not found'],
  ])('rejects %s without writing an artifact', (_label, override, message) => {
    expect(() => invoke('artifact:promote-message', {
      conversationId: 'conv-1',
      messageId: 'msg-1',
      title: 'Title',
      kind: 'document',
      scope: { type: 'global' },
      filePath: 'output.md',
      ...override,
    })).toThrow(message)
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM artifacts').get()).toEqual({ n: 0 })
  })
})

describe('saveFinalizedPlanArtifact', () => {
  it('writes a versioned plan with message provenance and appends a chat artifact reference', () => {
    state.db!.prepare("INSERT INTO conversations (id, title, project_id) VALUES ('conv-1', 'Unify settings UI', 'proj-1')").run()

    const result = saveFinalizedPlanArtifact({
      conversationId: 'conv-1',
      sourceMessageId: 'assistant-1',
      plan: '# Plan\n\n1. Inspect\n2. Implement',
    })!

    expect(result).toEqual({ artifactId: expect.any(String), versionId: expect.any(String) })
    expect(state.db!.prepare('SELECT title, kind, project_id FROM artifacts WHERE id = ?').get(result.artifactId))
      .toEqual({ title: 'Plan: Unify settings UI', kind: 'plan', project_id: 'proj-1' })
    expect(state.db!.prepare('SELECT source_message_id FROM artifact_versions WHERE id = ?').get(result.versionId))
      .toEqual({ source_message_id: 'assistant-1' })
    const file = state.db!.prepare('SELECT absolute_path FROM artifact_files WHERE version_id = ?').get(result.versionId) as { absolute_path: string }
    expect(readFileSync(file.absolute_path, 'utf8')).toBe('# Plan\n\n1. Inspect\n2. Implement')
    const refs = state.db!.prepare("SELECT content FROM messages WHERE conversation_id = 'conv-1' AND role = 'system'").all() as { content: string }[]
    expect(refs).toHaveLength(1)
    expect(refs[0].content).toContain('__artifact-ref:')
    expect(refs[0].content).toContain(result.artifactId)
    expect(refs[0].content).toContain('"kind":"plan"')
  })

  it('saves nothing for a blank plan or an unknown conversation', () => {
    state.db!.prepare("INSERT INTO conversations (id, title) VALUES ('conv-1', 'Chat')").run()
    expect(saveFinalizedPlanArtifact({ conversationId: 'conv-1', sourceMessageId: 'a', plan: '  ' })).toBeNull()
    expect(saveFinalizedPlanArtifact({ conversationId: 'missing', sourceMessageId: 'a', plan: '# Plan' })).toBeNull()
    expect(state.db!.prepare('SELECT COUNT(*) AS n FROM artifacts').get()).toEqual({ n: 0 })
  })
})
