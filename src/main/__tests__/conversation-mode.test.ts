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
