import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeBaseSchema, runMigrations } from '../database-migrations'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---------------------------------------------------------------------------
// Hoist mocks for child_process so the vi.mock factory can reference them
// ---------------------------------------------------------------------------

const { spawnMock, execSyncMock, execFileMock, showOpenDialogMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  execSyncMock: vi.fn(),
  execFileMock: vi.fn(),
  showOpenDialogMock: vi.fn(),
}))

vi.mock('child_process', () => ({
  spawn: spawnMock,
  execSync: execSyncMock,
  execFile: execFileMock,
  exec: vi.fn(),
  spawnSync: vi.fn(),
}))

vi.mock('util', () => ({
  promisify: (fn: unknown) => fn === execFileMock ? execFileMock : fn,
}))

// ---------------------------------------------------------------------------
// Mock electron, database, and safe-handle before importing the module
// ---------------------------------------------------------------------------

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => require('os').tmpdir()) },
  BrowserWindow: class { static getAllWindows() { return [] } },
  dialog: { showOpenDialog: showOpenDialogMock },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn((value: string) => Buffer.from(value)),
    decryptString: vi.fn((value: Buffer) => value.toString()),
  },
}))

vi.mock('../database', () => ({
  getDatabase: vi.fn(),
}))

vi.mock('../safe-handle', () => ({
  safeHandle: vi.fn(),
}))

vi.mock('../local-feed-server', () => ({
  startFeedServer: vi.fn().mockResolvedValue(12345),
  stopFeedServer: vi.fn(),
  getFeedUrl: vi.fn().mockReturnValue('http://127.0.0.1:12345'),
  getFeedLanUrl: vi.fn().mockReturnValue('http://192.168.1.100:12345'),
  getFeedPort: vi.fn().mockReturnValue(12345),
  isFeedRunning: vi.fn().mockReturnValue(false),
  getFeedDir: vi.fn().mockReturnValue(''),
}))

vi.mock('../ws-server', () => ({
  getTailscaleIp: vi.fn().mockReturnValue(null),
  broadcastToMobile: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const openDatabases: Database.Database[] = []
let fixtureJdk: string

beforeEach(() => {
  fixtureJdk = mkdtempSync(join(tmpdir(), 'nexy-jdk-fixture-'))
  mkdirSync(join(fixtureJdk, 'bin'))
  writeFileSync(join(fixtureJdk, 'bin', process.platform === 'win32' ? 'jlink.exe' : 'jlink'), '')
  vi.stubEnv('JAVA_HOME', fixtureJdk)
})

function createDatabase() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  initializeBaseSchema(db)
  runMigrations(db)
  openDatabases.push(db)
  return db
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close()
  }
  spawnMock.mockReset()
  execSyncMock.mockReset()
  execFileMock.mockReset()
  showOpenDialogMock.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(fixtureJdk, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Tests: getAndroidWorkspaceInfo
// ---------------------------------------------------------------------------

describe('getAndroidWorkspaceInfo', () => {
  let db: Database.Database

  beforeEach(() => {
    db = createDatabase()
  })

  it('returns git metadata when path is a git repo', async () => {
    execFileMock
      .mockResolvedValueOnce({ stdout: 'main\n', stderr: '' })   // git rev-parse --abbrev-ref HEAD
      .mockResolvedValueOnce({ stdout: '', stderr: '' })          // git status --porcelain (clean)
      .mockResolvedValueOnce({ stdout: 'abc123\n', stderr: '' })  // git rev-parse --short HEAD
      .mockResolvedValueOnce({ stdout: '1063\n', stderr: '' })    // git rev-list --count HEAD
    execSyncMock.mockImplementationOnce(() => { throw new Error('no gradlew') })

    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(process.cwd())

    const { getAndroidWorkspaceInfo } = await import('../android-handlers')
    const info = await getAndroidWorkspaceInfo(db)

    expect(info.isGitRepo).toBe(true)
    expect(info.path).toBe(process.cwd())
    expect(info.branch).toBe('main')
    expect(info.commitSha).toBe('abc123')
    expect(info.dirty).toBe(false)
  })

  it('derives versionCode/versionName using the APK release offset', async () => {
    execFileMock
      .mockResolvedValueOnce({ stdout: 'main\n', stderr: '' })    // abbrev-ref
      .mockResolvedValueOnce({ stdout: '', stderr: '' })           // status
      .mockResolvedValueOnce({ stdout: 'abc123\n', stderr: '' })   // short HEAD
      .mockResolvedValueOnce({ stdout: '1063\n', stderr: '' })     // rev-list --count HEAD
    execSyncMock.mockImplementationOnce(() => { throw new Error('no gradlew') })

    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(process.cwd())

    const { getAndroidWorkspaceInfo } = await import('../android-handlers')
    const info = await getAndroidWorkspaceInfo(db)

    expect(info.versionCode).toBe(1064)
    expect(info.versionName).toBe('1.0.1064')
  })

  it('returns isGitRepo false when path is not a git repo', async () => {
    execFileMock.mockRejectedValue(new Error('not a git repo'))

    const tmpDir = require('os').tmpdir() as string
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(tmpDir)

    const { getAndroidWorkspaceInfo } = await import('../android-handlers')
    const info = await getAndroidWorkspaceInfo(db)

    expect(info.isGitRepo).toBe(false)
    expect(info.branch).toBeNull()
    expect(info.commitSha).toBeNull()
    expect(info.dirty).toBe(false)
  })

  it('returns null path when no workspace setting is stored', async () => {
    const { getAndroidWorkspaceInfo } = await import('../android-handlers')
    const info = await getAndroidWorkspaceInfo(db)

    expect(info.path).toBe('')
    expect(info.isGitRepo).toBe(false)
  })

  it('returns null versionCode/versionName when the path is not a git repo and Gradle is unavailable', async () => {
    execFileMock.mockRejectedValue(new Error('not a git repo'))
    execSyncMock.mockImplementationOnce(() => { throw new Error('gradlew not found') })

    const tmpDir = require('os').tmpdir() as string
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(tmpDir)

    const { getAndroidWorkspaceInfo } = await import('../android-handlers')
    const info = await getAndroidWorkspaceInfo(db)

    expect(info.versionCode).toBeNull()
    expect(info.versionName).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Tests: android:set-workspace-path
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — android:set-workspace-path', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('persists the path to settings', async () => {
    const handler = handlers.get('android:set-workspace-path')
    expect(handler).toBeDefined()

    // set-workspace-path calls getAndroidWorkspaceInfo which calls execSync for git
    execSyncMock.mockImplementation(() => { throw new Error('not a git repo') })

    const tmpDir = require('os').tmpdir() as string
    await handler?.({}, tmpDir)

    const row = db.prepare("SELECT value FROM settings WHERE key = 'android_workspace_path'").get() as { value: string } | undefined
    expect(row?.value).toBe(tmpDir)
  })

  it('returns workspace info with the new path', async () => {
    execSyncMock.mockImplementation(() => { throw new Error('not a git repo') })

    const handler = handlers.get('android:set-workspace-path')
    const tmpDir = require('os').tmpdir() as string
    const result = await handler?.({}, tmpDir)

    expect(result).toHaveProperty('path', tmpDir)
    expect(result).toHaveProperty('isGitRepo')
  })
})

// ---------------------------------------------------------------------------
// Tests: android:start-command
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — android:start-command', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(process.cwd())

    spawnMock.mockReturnValue({
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn(),
      kill: vi.fn(),
    })

    // getAndroidWorkspaceInfo calls execSync for git — mock it to throw (caught silently)
    execSyncMock.mockImplementation(() => { throw new Error('no git here') })

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('inserts a build_records row with platform=android', async () => {
    const handler = handlers.get('android:start-command')
    await handler?.({}, 'assembleDebug')

    const row = db.prepare("SELECT * FROM build_records WHERE platform = 'android'").get() as Record<string, unknown> | undefined
    expect(row).toBeDefined()
    expect(row?.command).toBe('assembleDebug')
    expect(row?.status).toBe('running')
    expect(row?.platform).toBe('android')
  })

  it('imports and persists the Firebase Android client configuration from the UI', async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import('fs')
    const { join } = await import('path')
    const tempDir = mkdtempSync(join(require('os').tmpdir(), 'nexy-firebase-import-'))
    const configPath = join(tempDir, 'google-services.json')
    writeFileSync(configPath, JSON.stringify({
      project_info: { project_id: 'nexy-project' },
      client: [{ client_info: { android_client_info: { package_name: 'io.nexy.android' } } }],
    }))
    showOpenDialogMock.mockResolvedValue({ canceled: false, filePaths: [configPath] })

    try {
      const result = await handlers.get('android:import-firebase-client')?.({})
      expect(result).toEqual(expect.objectContaining({
        saved: true,
        status: { configured: true, projectId: 'nexy-project', packageName: 'io.nexy.android' },
      }))
      const { getAndroidFirebaseClientStatus } = await import('../android-handlers')
      expect(getAndroidFirebaseClientStatus(db)).toEqual({
        configured: true,
        projectId: 'nexy-project',
        packageName: 'io.nexy.android',
      })
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('stages the saved Firebase client config only for the Gradle process', async () => {
    const { mkdtempSync, existsSync, mkdirSync, rmSync } = await import('fs')
    const { join } = await import('path')
    const workspace = mkdtempSync(join(require('os').tmpdir(), 'nexy-firebase-build-'))
    const target = join(workspace, 'app', 'google-services.json')
    mkdirSync(join(workspace, 'app'), { recursive: true })
    const closeHandlers: Array<(code: number) => Promise<void>> = []
    const config = JSON.stringify({
      project_info: { project_id: 'nexy-project' },
      client: [{ client_info: { android_client_info: { package_name: 'io.nexy.android' } } }],
    })
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_firebase_client_config', ?)").run(config)
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(workspace)
    execFileMock.mockRejectedValue(new Error('not a git repo'))
    spawnMock.mockReturnValue({
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn((event: string, handler: (code: number) => Promise<void>) => {
        if (event === 'close') closeHandlers.push(handler)
      }),
      kill: vi.fn(),
    })

    try {
      await handlers.get('android:start-command')?.({}, 'assembleDebug')
      expect(existsSync(target)).toBe(true)
      await closeHandlers[0]?.(0)
      expect(existsSync(target)).toBe(false)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('spawns assembleDebug with correct args', async () => {
    const handler = handlers.get('android:start-command')
    await handler?.({}, 'assembleDebug')

    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(['assembleDebug']),
      expect.objectContaining({ shell: true })
    )
  })

  it('spawns assembleRelease with correct args', async () => {
    const handler = handlers.get('android:start-command')
    await handler?.({}, 'assembleRelease')

    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(['assembleRelease', '--console=plain', '--stacktrace']),
      expect.any(Object)
    )
  })

  it('reserves an increasing APK version code for every desktop release build', async () => {
    const handler = handlers.get('android:start-command')

    await handler?.({}, 'assembleRelease')
    await handler?.({}, 'assembleRelease')

    const releaseCalls = spawnMock.mock.calls.filter((call) => call[1]?.includes('assembleRelease'))
    expect(releaseCalls).toHaveLength(2)
    expect(releaseCalls[0]?.[2]).toEqual(expect.objectContaining({
      env: expect.objectContaining({ NEXY_ANDROID_VERSION_CODE: '1' }),
    }))
    expect(releaseCalls[1]?.[2]).toEqual(expect.objectContaining({
      env: expect.objectContaining({ NEXY_ANDROID_VERSION_CODE: '2' }),
    }))

    const codes = db.prepare(
      "SELECT version_code FROM build_records WHERE platform = 'android' AND command = 'assembleRelease' ORDER BY started_at ASC"
    ).all() as Array<{ version_code: number }>
    expect(codes.map((row) => row.version_code)).toEqual([1, 2])
  })

  it('injects signing env vars for assembleRelease', async () => {
    const signingConfig = { keystorePath: '/key.jks', keystorePassword: 'pass', keyAlias: 'key', keyPassword: 'kpass' }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_signing_config', ?)").run(JSON.stringify(signingConfig))

    const handler = handlers.get('android:start-command')
    const result = await handler?.({}, 'assembleRelease')

    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(['assembleRelease']),
      expect.objectContaining({
        env: expect.objectContaining({
          NEXY_KEYSTORE_PATH: '/key.jks',
          NEXY_KEY_ALIAS: 'key',
          NEXY_ANDROID_BUILD_ID: result.buildId,
          NEXY_ANDROID_BUILD_TIMESTAMP: expect.any(String),
        })
      })
    )
  })

  it('generates and injects an internal signing config for assembleRelease when none exists', async () => {
    const { app } = await import('electron')
    const { mkdirSync, rmSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const userDataDir = join(tmpDir, `nexy-user-data-${Date.now()}`)
    const keystorePath = join(userDataDir, 'android-signing', 'nexy-internal-release.p12')

    mkdirSync(userDataDir, { recursive: true })
    vi.mocked(app.getPath).mockReturnValue(userDataDir)
    execFileMock.mockImplementation((command: string) => {
      if (command === 'keytool') return Promise.resolve({ stdout: '', stderr: '' })
      return Promise.reject(new Error('metadata unavailable'))
    })

    try {
      const handler = handlers.get('android:start-command')
      await handler?.({}, 'assembleRelease')

      expect(execFileMock).toHaveBeenCalledWith(
        'keytool',
        expect.arrayContaining(['-genkeypair', '-keystore', keystorePath, '-alias', 'nexy-internal-release']),
        expect.objectContaining({ timeout: 30000 })
      )
      expect(spawnMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(['assembleRelease']),
        expect.objectContaining({
          env: expect.objectContaining({
            NEXY_KEYSTORE_PATH: keystorePath,
            NEXY_KEY_ALIAS: 'nexy-internal-release',
          })
        })
      )

      const row = db.prepare("SELECT value FROM settings WHERE key = 'android_signing_config'").get() as { value: string } | undefined
      const saved = JSON.parse(row?.value ?? '{}')
      expect(saved.generated).toBe(true)
      expect(saved.keystorePath).toBe(keystorePath)
    } finally {
      rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  it('does NOT inject signing env vars for assembleDebug', async () => {
    const signingConfig = { keystorePath: '/key.jks', keystorePassword: 'pass', keyAlias: 'key', keyPassword: 'kpass' }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_signing_config', ?)").run(JSON.stringify(signingConfig))

    const handler = handlers.get('android:start-command')
    await handler?.({}, 'assembleDebug')

    const callArgs = spawnMock.mock.calls[0]
    const spawnEnv = callArgs[2]?.env ?? process.env
    expect(spawnEnv).not.toHaveProperty('NEXY_KEYSTORE_PATH')
  })

  it('does NOT inject signing env vars for test', async () => {
    const handler = handlers.get('android:start-command')
    await handler?.({}, 'test')

    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(['test']),
      expect.any(Object)
    )
    const callArgs = spawnMock.mock.calls[0]
    const spawnEnv = callArgs[2]?.env ?? process.env
    expect(spawnEnv).not.toHaveProperty('NEXY_KEYSTORE_PATH')
  })

  it('returns a buildId', async () => {
    const handler = handlers.get('android:start-command')
    const result = await handler?.({}, 'test')
    expect(result).toHaveProperty('buildId')
    expect(typeof result.buildId).toBe('string')
  })

  it('records versionCode, artifact paths, and checksums when a build completes', async () => {
    const startedAt = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(startedAt)
    const { createHash } = await import('crypto')
    const { mkdirSync, rmSync, writeFileSync, utimesSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-android-build-${Date.now()}`)
    const artifactDir = join(wsDir, 'app', 'build', 'outputs', 'apk', 'debug')
    const artifactPath = join(artifactDir, 'app-debug.apk')
    const artifactBody = Buffer.from('debug apk')
    const closeHandlers: Array<(code: number) => Promise<void>> = []

    mkdirSync(artifactDir, { recursive: true })
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)

    execFileMock.mockImplementation((command: string, args: string[]) => {
      if (command === 'git' && args.includes('--abbrev-ref')) {
        return Promise.resolve({ stdout: 'main\n', stderr: '' })
      }
      if (command === 'git' && args.includes('--porcelain')) {
        return Promise.resolve({ stdout: '', stderr: '' })
      }
      if (command === 'git' && args.includes('--short')) {
        return Promise.resolve({ stdout: 'abc123\n', stderr: '' })
      }
      if (args.includes('properties')) {
        return Promise.resolve({ stdout: 'versionCode: 42\nversionName: 1.2.3\n', stderr: '' })
      }
      return Promise.reject(new Error(`unexpected command ${command} ${args.join(' ')}`))
    })
    spawnMock.mockReturnValue({
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn((event: string, handler: (code: number) => Promise<void>) => {
        if (event === 'close') closeHandlers.push(handler)
      }),
      kill: vi.fn(),
    })

    try {
      const handler = handlers.get('android:start-command')
      const result = await handler?.({}, 'assembleDebug')
      writeFileSync(artifactPath, artifactBody)
      utimesSync(artifactPath, startedAt / 1000, startedAt / 1000)
      const staleArtifact = join(artifactDir, 'old-debug.apk')
      writeFileSync(staleArtifact, 'stale build')
      utimesSync(staleArtifact, startedAt / 1000 - 1, startedAt / 1000 - 1)
      await closeHandlers[0]?.(0)

      const row = db.prepare('SELECT * FROM build_records WHERE id = ?').get(result.buildId) as Record<string, unknown>
      const artifactPaths = JSON.parse(row.artifact_paths as string) as string[]
      const artifactChecksums = JSON.parse(row.artifact_checksums as string) as Record<string, string>
      const expectedChecksum = createHash('sha256').update(artifactBody).digest('hex')

      expect(row.status).toBe('success')
      expect(row.version).toBe('1.2.3')
      expect(row.version_code).toBe(42)
      expect(row.started_at).toBe(startedAt)
      expect(artifactPaths).toEqual([artifactPath])
      expect(artifactChecksums).toEqual({ [artifactPath]: expectedChecksum })
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------------------
// Tests: android:get-records
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — android:get-records', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('returns only android platform records', async () => {
    db.prepare(
      `INSERT INTO build_records (id, workspace_path, platform, command, status, started_at)
       VALUES ('r1', '/ws', 'android', 'assembleDebug', 'success', 1000)`
    ).run()
    db.prepare(
      `INSERT INTO build_records (id, workspace_path, platform, command, status, started_at)
       VALUES ('r2', '/ws', 'win32', 'package', 'success', 1001)`
    ).run()

    const handler = handlers.get('android:get-records')
    const records = await handler?.({})
    expect(records).toHaveLength(1)
    expect(records[0].id).toBe('r1')
    expect(records[0].platform).toBe('android')
  })

  it('does not return desktop build records', async () => {
    db.prepare(
      `INSERT INTO build_records (id, workspace_path, platform, command, status, started_at)
       VALUES ('d1', '/ws', 'win32', 'typecheck', 'success', 999)`
    ).run()

    const handler = handlers.get('android:get-records')
    const records = await handler?.({})
    expect(records).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Tests: android:set-signing-config / android:get-signing-config
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — signing config', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('round-trips signing config as JSON', async () => {
    const config = { keystorePath: '/key.jks', keystorePassword: 'pass123', keyAlias: 'mykey', keyPassword: 'kp456' }

    const setHandler = handlers.get('android:set-signing-config')
    await setHandler?.({}, config)

    const getHandler = handlers.get('android:get-signing-config')
    const retrieved = await getHandler?.({})
    expect(retrieved).toEqual({ ...config, generated: false })
  })

  it('returns null when no config is stored', async () => {
    const handler = handlers.get('android:get-signing-config')
    const result = await handler?.({})
    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Tests: android:list-adb-devices
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — android:list-adb-devices', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('parses adb devices -l output correctly', async () => {
    execSyncMock.mockReturnValue(
      'List of devices attached\nR58M123456\tdevice product:beyond1 model:SM_G973F transport_id:1\n'
    )

    const handler = handlers.get('android:list-adb-devices')
    const devices = await handler?.({})
    expect(devices).toHaveLength(1)
    expect(devices[0].serial).toBe('R58M123456')
    expect(devices[0].state).toBe('device')
    expect(devices[0].model).toBe('SM_G973F')
  })

  it('returns empty array when adb is not found', async () => {
    execSyncMock.mockImplementation(() => { throw new Error('adb not found') })

    const handler = handlers.get('android:list-adb-devices')
    const devices = await handler?.({})
    expect(devices).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Tests: android:install-apk
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — android:install-apk', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('installs an APK inside the configured Android workspace through adb', async () => {
    const { mkdirSync, rmSync, writeFileSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-adb-install-${Date.now()}`)
    const apkPath = join(wsDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')

    mkdirSync(join(wsDir, 'app', 'build', 'outputs', 'apk', 'debug'), { recursive: true })
    writeFileSync(apkPath, Buffer.from('apk'))
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)
    spawnMock.mockReturnValue({
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn((event: string, handler: (code: number) => void) => {
        if (event === 'close') handler(0)
      }),
    })

    try {
      const handler = handlers.get('android:install-apk')
      const result = await handler?.({}, 'device-1', apkPath)

      expect(result).toEqual({ success: true })
      expect(spawnMock).toHaveBeenCalledWith(expect.stringMatching(/adb(?:\.exe)?$/i), ['-s', 'device-1', 'install', '-r', apkPath], { shell: false, windowsHide: true })
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
    }
  })

  it('rejects non-APK artifacts before invoking adb', async () => {
    const { mkdirSync, rmSync, writeFileSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-adb-aab-${Date.now()}`)
    const aabPath = join(wsDir, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab')

    mkdirSync(join(wsDir, 'app', 'build', 'outputs', 'bundle', 'release'), { recursive: true })
    writeFileSync(aabPath, Buffer.from('aab'))
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)

    try {
      const handler = handlers.get('android:install-apk')
      const result = await handler?.({}, 'device-1', aabPath)

      expect(result.success).toBe(false)
      expect(result.error).toContain('APK')
      expect(spawnMock).not.toHaveBeenCalled()
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
    }
  })

  it('rejects APK paths outside the configured Android workspace', async () => {
    const { mkdirSync, rmSync, writeFileSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-adb-ws-${Date.now()}`)
    const outsideDir = join(tmpDir, `nexy-adb-outside-${Date.now()}`)
    const apkPath = join(outsideDir, 'app-debug.apk')

    mkdirSync(wsDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(apkPath, Buffer.from('apk'))
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)

    try {
      const handler = handlers.get('android:install-apk')
      const result = await handler?.({}, 'device-1', apkPath)

      expect(result.success).toBe(false)
      expect(result.error).toContain('inside the Android workspace')
      expect(spawnMock).not.toHaveBeenCalled()
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
      rmSync(outsideDir, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------------------
// Tests: android:publish-update
// ---------------------------------------------------------------------------

describe('registerAndroidHandlers — android:publish-update', () => {
  let db: Database.Database
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  let handlers: Map<string, Function>

  beforeEach(async () => {
    db = createDatabase()
    handlers = new Map()

    const { safeHandle } = await import('../safe-handle')
    vi.mocked(safeHandle).mockImplementation((channel, handler) => {
      handlers.set(channel, handler)
    })

    const { getDatabase } = await import('../database')
    vi.mocked(getDatabase).mockReturnValue(db)

    const { registerAndroidHandlers } = await import('../android-handlers')
    registerAndroidHandlers()
  })

  it('returns error when no feed path is configured', async () => {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(process.cwd())

    const handler = handlers.get('android:publish-update')
    const result = await handler?.({})
    expect(result.published).toBe(false)
    expect(result.error).toContain('feed path')
  })

  it('returns error when no release APK exists', async () => {
    const tmpDir = require('os').tmpdir() as string
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(tmpDir)
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('local_update_feed_path', ?)").run(tmpDir)

    const handler = handlers.get('android:publish-update')
    const result = await handler?.({})
    expect(result.published).toBe(false)
    expect(result.error).toContain('APK')
  })

  it('writes manifest JSON when APK and feed path are present', async () => {
    const { mkdirSync, writeFileSync, rmSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-android-test-${Date.now()}`)
    const feedDir = join(tmpDir, `nexy-feed-test-${Date.now()}`)
    const apkDir = join(wsDir, 'app', 'build', 'outputs', 'apk', 'release')

    mkdirSync(apkDir, { recursive: true })
    mkdirSync(feedDir, { recursive: true })
    writeFileSync(join(apkDir, 'app-release.apk'), Buffer.alloc(100))

    try {
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('local_update_feed_path', ?)").run(feedDir)

      const handler = handlers.get('android:publish-update')
      const result = await handler?.({})

      expect(result.published).toBe(true)
      expect(result.manifest).toBeDefined()
      expect(result.manifest?.artifactUrl).toContain('android')

      const { existsSync, readFileSync } = await import('fs')
      const manifestPath = join(feedDir, 'android', 'android-update.json')
      expect(existsSync(manifestPath)).toBe(true)
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      expect(manifest).toHaveProperty('versionCode')
      expect(manifest).toHaveProperty('checksum')
      expect(manifest).toHaveProperty('artifactUrl')
      expect(manifest).toHaveProperty('publishedAt')
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
      rmSync(feedDir, { recursive: true, force: true })
    }
  })

  it('publishes the APK and identity from the same successful build record', async () => {
    const { createHash } = await import('crypto')
    const { mkdirSync, writeFileSync, rmSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-android-recorded-${Date.now()}`)
    const feedDir = join(tmpDir, `nexy-feed-recorded-${Date.now()}`)
    const apkDir = join(wsDir, 'app', 'build', 'outputs', 'apk', 'release')
    const recordedApk = join(apkDir, 'recorded-release.apk')
    const unrelatedApk = join(apkDir, 'newer-but-unrecorded.apk')
    const body = Buffer.from('recorded release apk')
    const checksum = createHash('sha256').update(body).digest('hex')

    mkdirSync(apkDir, { recursive: true })
    mkdirSync(feedDir, { recursive: true })
    writeFileSync(recordedApk, body)
    writeFileSync(unrelatedApk, Buffer.from('unrelated apk'))

    try {
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('local_update_feed_path', ?)").run(feedDir)
      db.prepare(
        `INSERT INTO build_records
          (id, workspace_path, commit_sha, branch, version, version_code, platform, command, status,
           artifact_paths, artifact_checksums, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, 'android', 'assembleRelease', 'success', ?, ?, ?, ?)`
      ).run(
        'release-build-id',
        wsDir,
        'deadbee',
        'main',
        '1.0.77',
        77,
        JSON.stringify([recordedApk]),
        JSON.stringify({ [recordedApk]: checksum }),
        1234,
        2345,
      )

      const handler = handlers.get('android:publish-update')
      const result = await handler?.({})

      expect(result.published).toBe(true)
      expect(result.manifest).toMatchObject({
        versionCode: 77,
        versionName: '1.0.77',
        commitSha: 'deadbee',
        buildId: 'release-build-id',
        builtAt: 1234,
        checksum,
      })
      expect(result.manifest.artifactUrl).toContain('recorded-release.apk')
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
      rmSync(feedDir, { recursive: true, force: true })
    }
  })

  it('refuses to publish an unsigned release APK', async () => {
    const { mkdirSync, writeFileSync, existsSync, rmSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const wsDir = join(tmpDir, `nexy-android-unsigned-${Date.now()}`)
    const feedDir = join(tmpDir, `nexy-feed-unsigned-${Date.now()}`)
    const apkDir = join(wsDir, 'app', 'build', 'outputs', 'apk', 'release')

    mkdirSync(apkDir, { recursive: true })
    mkdirSync(feedDir, { recursive: true })
    // Gradle emits this name when no signing config is applied.
    writeFileSync(join(apkDir, 'app-release-unsigned.apk'), Buffer.alloc(100))

    try {
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('android_workspace_path', ?)").run(wsDir)
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('local_update_feed_path', ?)").run(feedDir)

      const handler = handlers.get('android:publish-update')
      const result = await handler?.({})

      expect(result.published).toBe(false)
      expect(result.error).toMatch(/unsigned/i)
      expect(existsSync(join(feedDir, 'android', 'android-update.json'))).toBe(false)
    } finally {
      rmSync(wsDir, { recursive: true, force: true })
      rmSync(feedDir, { recursive: true, force: true })
    }
  })
})

describe('getAndroidUpdateManifest', () => {
  let db: Database.Database

  beforeEach(() => {
    db = createDatabase()
  })

  it('reads the published Android manifest from the configured feed path', async () => {
    const { mkdirSync, rmSync, writeFileSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const feedDir = join(tmpDir, `nexy-feed-manifest-${Date.now()}`)
    const androidDir = join(feedDir, 'android')
    const manifest = {
      versionCode: 7,
      versionName: '0.7.0',
      commitSha: 'abc123',
      changelog: '',
      checksum: 'checksum',
      artifactUrl: 'http://127.0.0.1/android/app-release.apk',
      publishedAt: 1000,
    }

    mkdirSync(androidDir, { recursive: true })
    writeFileSync(join(androidDir, 'android-update.json'), JSON.stringify(manifest))
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('local_update_feed_path', ?)").run(feedDir)

    try {
      const { getAndroidUpdateManifest } = await import('../android-handlers')
      expect(await getAndroidUpdateManifest(db)).toEqual({ ...manifest, artifactUrls: [manifest.artifactUrl] })
    } finally {
      rmSync(feedDir, { recursive: true, force: true })
    }
  })

  it('rewrites the artifact URL to the live feed origin when the feed server is running', async () => {
    const { mkdirSync, rmSync, writeFileSync } = await import('fs')
    const { join } = await import('path')
    const tmpDir = require('os').tmpdir() as string
    const feedDir = join(tmpDir, `nexy-feed-rewrite-${Date.now()}`)
    const androidDir = join(feedDir, 'android')
    const manifest = {
      versionCode: 7,
      versionName: '0.7.0',
      commitSha: 'abc123',
      changelog: '',
      checksum: 'checksum',
      artifactUrl: 'http://192.168.0.9:54321/android/app-release.apk',
      publishedAt: 1000,
    }

    mkdirSync(androidDir, { recursive: true })
    writeFileSync(join(androidDir, 'android-update.json'), JSON.stringify(manifest))
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('local_update_feed_path', ?)").run(feedDir)

    const feedServer = await import('../local-feed-server')
    vi.mocked(feedServer.isFeedRunning).mockReturnValue(true)

    try {
      const { getAndroidUpdateManifest } = await import('../android-handlers')
      const result = await getAndroidUpdateManifest(db)
      expect(result?.artifactUrl).toBe('http://192.168.1.100:12345/android/app-release.apk')
    } finally {
      vi.mocked(feedServer.isFeedRunning).mockReturnValue(false)
      rmSync(feedDir, { recursive: true, force: true })
    }
  })

  it('returns null when no Android manifest has been published', async () => {
    const { getAndroidUpdateManifest } = await import('../android-handlers')

    expect(await getAndroidUpdateManifest(db)).toBeNull()
  })
})
