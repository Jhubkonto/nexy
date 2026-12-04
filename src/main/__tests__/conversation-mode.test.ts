import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'
import { updateConversationMode } from '../conversation-mode'

describe('shared conversation mode updates', () => {
  let db: Database.Database
  beforeEach(() => {
    db = new Database(':memory:')
    initializeBaseSchema(db)
    runMigrations(db)
    db.prepare("INSERT INTO conversations (id, title) VALUES ('chat', 'Chat')").run()
  })
  afterEach(() => db.close())
  it('migrates existing chats to CLI default and preserves speed across partial updates and migration reruns', () => {
    expect(db.prepare("SELECT cli_speed_override FROM conversations WHERE id = 'chat'").get()).toEqual({ cli_speed_override: null })
    updateConversationMode(db, 'chat', { cliSpeedOverride: 'ultrafast' })
    expect(updateConversationMode(db, 'chat', { thinkingEffortOverride: 'low' }).cliSpeedOverride).toBe('ultrafast')
    runMigrations(db)
    expect(db.prepare("SELECT cli_speed_override FROM conversations WHERE id = 'chat'").get()).toEqual({ cli_speed_override: 'ultrafast' })
    expect(updateConversationMode(db, 'chat', { cliSpeedOverride: null }).cliSpeedOverride).toBeNull()
  })
  it.each(['standard', 'fast', 'ultrafast'] as const)('persists %s and normalizes invalid speeds', (cliSpeedOverride) => {
    expect(updateConversationMode(db, 'chat', { cliSpeedOverride }).cliSpeedOverride).toBe(cliSpeedOverride)
    expect(db.prepare("SELECT cli_speed_override FROM conversations WHERE id = 'chat'").get()).toEqual({ cli_speed_override: cliSpeedOverride })
    expect(updateConversationMode(db, 'chat', { cliSpeedOverride: 'turbo' }).cliSpeedOverride).toBeNull()
  })
  it('clears incompatible Ultrafast while keeping compatible speed choices for Claude', () => {
    db.prepare("UPDATE conversations SET cli_backend = 'claude-cli' WHERE id = 'chat'").run()
    expect(updateConversationMode(db, 'chat', { cliSpeedOverride: 'ultrafast' }).cliSpeedOverride).toBeNull()
    expect(updateConversationMode(db, 'chat', { cliSpeedOverride: 'fast' }).cliSpeedOverride).toBe('fast')
  })
  it('preserves omitted fields and clears explicit nulls using the same operation for both transports', () => {
    updateConversationMode(db, 'chat', { thinkingEffortOverride: 'high', fullAutoApproveOverride: true })
    expect(updateConversationMode(db, 'chat', { codexExecutionModeOverride: 'plan' })).toMatchObject({
      thinkingEffortOverride: 'high', fullAutoApproveOverride: 1, codexExecutionModeOverride: 'plan',
    })
    expect(updateConversationMode(db, 'chat', { thinkingEffortOverride: null, cliModeOverride: 'unknown', fullAutoApproveOverride: false })).toMatchObject({
      thinkingEffortOverride: null, fullAutoApproveOverride: 0, cliModeOverride: null, codexExecutionModeOverride: 'plan',
    })
  })
  it.each([null, [], 'bypassPermissions'])('rejects malformed input %s before changing persistence', (input) => {
    expect(() => updateConversationMode(db, 'chat', input)).toThrow('Invalid conversation mode request')
    expect(db.prepare("SELECT cli_mode_override FROM conversations WHERE id = 'chat'").get()).toEqual({ cli_mode_override: null })
  })
})
