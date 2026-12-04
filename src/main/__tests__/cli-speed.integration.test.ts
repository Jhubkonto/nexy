import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { initializeBaseSchema, MIGRATIONS, runMigrations } from '../database-migrations'
import { updateConversationMode } from '../conversation-mode'

it('migrates a saved database and retains speed and default resets across restarts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexy-cli-speed-'))
  const path = join(directory, 'chat.db')
  let db = new Database(path)
  try {
    initializeBaseSchema(db)
    runMigrations(db, MIGRATIONS.filter(({ version }) => version < 110))
    db.prepare("INSERT INTO conversations (id, title) VALUES ('chat', 'Existing chat')").run()
    db.close()
    db = new Database(path)
    runMigrations(db)
    expect(updateConversationMode(db, 'chat', {}).cliSpeedOverride).toBeNull()
    updateConversationMode(db, 'chat', { cliSpeedOverride: 'ultrafast' })
    db.close()
    db = new Database(path)
    runMigrations(db)
    expect(updateConversationMode(db, 'chat', { thinkingEffortOverride: 'low' }).cliSpeedOverride).toBe('ultrafast')
    updateConversationMode(db, 'chat', { cliSpeedOverride: null })
    db.close()
    db = new Database(path)
    expect(updateConversationMode(db, 'chat', {}).cliSpeedOverride).toBeNull()
  } finally {
    if (db.open) db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
