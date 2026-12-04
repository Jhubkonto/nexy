import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'
const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('../database', () => ({ getDatabase: () => state.db! }))
import { discoveryMetadata, dispatchWsCommand, getOrCreateToken, normalizeExternalWssUrl, regenerateToken } from '../ws-server'

afterEach(() => { state.db?.close(); state.db = null })

describe('ws server pairing urls', () => {
  it('publishes discovery metadata without a pairing credential', () => {
    expect(discoveryMetadata()).toEqual({ protocol: 'wss', pairing: 'explicit' })
  })
  it('rotates a previously advertised token once while retaining dataset identity through future rotations', () => {
    state.db = new Database(':memory:')
    initializeBaseSchema(state.db)
    runMigrations(state.db)
    state.db.prepare("INSERT INTO settings (key, value) VALUES ('ws_token', 'previously-advertised')").run()
    const token = getOrCreateToken()
    expect(token).not.toBe('previously-advertised')
    expect(getOrCreateToken()).toBe(token)
    const dataset = createHash('sha256').update('previously-advertised').digest('hex').slice(0, 24)
    const rotated = regenerateToken()
    expect(rotated).not.toBe(token)
    expect(getOrCreateToken()).toBe(rotated)
    expect(state.db.prepare("SELECT value FROM settings WHERE key = 'ws_dataset_id'").get()).toEqual({ value: dataset })
  })
  it('catches asynchronous command failures and correlates the error with its command', async () => {
    const reply = vi.fn()
    await dispatchWsCommand(async () => { throw new Error('Failure') }, 'conversation:set-mode', {}, reply)
    expect(reply).toHaveBeenCalledWith({ event: 'error', data: { command: 'conversation:set-mode', message: 'Failure' } })
  })
  it('adds the active token to a secure external websocket url', () => {
    expect(normalizeExternalWssUrl('wss://nexy.example/mobile', 'token-123')).toBe(
      'wss://nexy.example/mobile?token=token-123',
    )
  })

  it('replaces a stale token on the secure external websocket url', () => {
    expect(normalizeExternalWssUrl('wss://nexy.example/mobile?token=old&foo=bar', 'new')).toBe(
      'wss://nexy.example/mobile?token=new&foo=bar',
    )
  })

  it('rejects plain websocket external urls for secure pairing', () => {
    expect(normalizeExternalWssUrl('ws://nexy.example/mobile', 'token-123')).toBeNull()
  })
})
