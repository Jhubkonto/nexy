import { createServer, type Server, type Socket } from 'node:net'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { McpSandboxProfile, McpSandboxRuntimeStatus } from '../shared/types'
import { normalizeMcpSandboxProfile } from '../shared/mcp-sandbox'
import { buildMcpProcessEnv } from './mcp-process-env'
import { debugLog } from './debug-mode'

export interface McpSandboxLaunchRequest {
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  profile?: McpSandboxProfile
  diagnosticLabel?: string
  /** Local cleanup performed only after the sandbox process has stopped. */
  cleanup?: () => void
}

export interface McpSandboxHandle {
  transport: StdioClientTransport
  status: McpSandboxRuntimeStatus
  close: () => Promise<void>
  /** Bounded tail of the helper's stderr: its own failures plus the server's startup output. */
  stderrTail: () => string
  /**
   * Resolves once the helper's stderr has ended (or after `timeoutMs`). The helper
   * flushes the sandboxed server's buffered diagnostics only as it exits, so read
   * the tail after this settles when explaining a failed start.
   */
  stderrSettled: (timeoutMs: number) => Promise<void>
}

interface ProxySession {
  token: string
  endpoint: string
  server: Server
  sockets: Set<Socket>
  request: McpSandboxLaunchRequest
  closed: boolean
  closing?: Promise<void>
  /** The helper has authenticated and owns the session until it exits. */
  claimed: boolean
  cleanup?: () => void
  expiryTimer?: NodeJS.Timeout
}

const HELPER_PROTOCOL_VERSION = 1
const sessions = new Map<string, ProxySession>()

function isTestRuntime(): boolean {
  // This is only a transport double for unit tests where StdioClientTransport itself is mocked.
  // Production and packaged builds always resolve and verify the native helper.
  return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true'
}

function helperFileName(): string {
  return process.platform === 'win32' ? 'mcp-sandbox.exe' : 'mcp-sandbox'
}

function verifyHelperIntegrity(helper: string): boolean {
  // Packaged helpers are accompanied by a digest generated in the release
  // workspace. This avoids asking users to install a certificate or change the
  // OS trust store merely to use an MCP server.
  const digestPath = `${helper}.sha256`
  try {
    const expected = readFileSync(digestPath, 'utf8').trim().split(/\s+/)[0].toLowerCase()
    const actual = createHash('sha256').update(readFileSync(helper)).digest('hex')
    if (/^[a-f0-9]{64}$/.test(expected) && actual === expected) return true
  } catch {
    // A production signer may append an Authenticode/code-signing envelope
    // after the package digest was generated. The signature then becomes the
    // integrity proof for the final bytes.
  }
  return verifyHelperSignature(helper)
}

function verifyHelperSignature(helper: string): boolean {
  if (process.platform === 'darwin') {
    return spawnSync('codesign', ['--verify', '--deep', '--strict', helper], { encoding: 'utf8', timeout: 2_000 }).status === 0
  }
  if (process.platform === 'win32') {
    const escaped = helper.replaceAll("'", "''")
    const signature = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-AuthenticodeSignature -LiteralPath '${escaped}').Status -eq 'Valid'`], { encoding: 'utf8', timeout: 2_000, windowsHide: true })
    return signature.status === 0 && /^true\s*$/i.test(signature.stdout ?? '')
  }
  return false
}

export function resolveMcpSandboxHelper(): string | null {
  const configured = process.env.NEXY_MCP_SANDBOX_PATH
  if (configured) return existsSync(configured) && verifyMcpSandboxHelper(configured) ? configured : null

  const resourceRoot = typeof process.resourcesPath === 'string' ? process.resourcesPath : ''
  const packagedPlatform = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
  const packagedName = `${packagedPlatform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
  const candidates = [
    resourceRoot && join(resourceRoot, 'mcp-sandbox', helperFileName()),
    resourceRoot && join(resourceRoot, 'mcp-sandbox', packagedName, helperFileName()),
    join(process.cwd(), 'mcp-sandbox', 'bin', packagedName, helperFileName()),
    join(process.cwd(), 'mcp-sandbox', 'target', 'release', helperFileName()),
    join(process.cwd(), 'mcp-sandbox', 'target', 'debug', helperFileName()),
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate) && verifyMcpSandboxHelper(candidate, Boolean(resourceRoot && candidate.startsWith(resourceRoot)))) ?? null
}

/** Rebuild the stable Nexy-owned Windows AppContainer profile; never weakens isolation. */
export function repairMcpSandboxProfile(): void {
  if (process.platform !== 'win32') throw new Error('Sandbox repair is available only on Windows')
  const helper = resolveMcpSandboxHelper()
  if (!helper) throw new Error('MCP sandbox helper is unavailable')
  const result = spawnSync(helper, ['--repair-profile'], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}`.trim()
    throw new Error(detail || 'Could not repair the Nexy sandbox profile')
  }
}

function verifyMcpSandboxHelper(helper: string, requireIntegrity = false): boolean {
  const result = spawnSync(helper, ['--version'], { encoding: 'utf8', timeout: 2_000, windowsHide: true })
  if (result.status !== 0 || !/^mcp-sandbox\s+\d+\.\d+\.\d+/i.test(result.stdout ?? '')) return false
  if (requireIntegrity && !verifyHelperIntegrity(helper)) return false
  if (process.platform === 'darwin' && process.env.NEXY_MCP_SANDBOX_REQUIRE_SIGNATURE === '1') return verifyHelperSignature(helper)
  if (process.platform === 'win32' && process.env.NEXY_MCP_SANDBOX_REQUIRE_SIGNATURE === '1') return verifyHelperSignature(helper)
  // Windows executables do not expose a meaningful POSIX executable bit.
  // Successful execution of the version probe above is the launchability
  // check for .exe helpers; only Unix helpers need the mode check below.
  if (process.platform === 'win32') return true
  // Linux release artifacts are integrity-checked by the packaging boundary and
  // must be executable; there is no universal desktop signing API to invoke.
  try { return (statSync(helper).mode & 0o111) !== 0 } catch { return false }
}

function helperEnvironment(): Record<string, string> {
  return buildMcpProcessEnv()
}

/** Retained helper stderr per connection; enough for a stack trace, bounded for long-lived servers. */
const STDERR_TAIL_BYTES = 16_384

/**
 * Continuously drains the transport's stderr into a rolling tail. Draining matters
 * beyond diagnostics: an unread pipe eventually applies back-pressure and stalls a
 * server that logs to stderr.
 */
function captureStderr(transport: StdioClientTransport): Pick<McpSandboxHandle, 'stderrTail' | 'stderrSettled'> {
  const stream = (transport as { stderr?: NodeJS.ReadableStream | null }).stderr ?? null
  let tail = ''
  let ended = !stream
  const waiters = new Set<() => void>()
  const finish = () => {
    ended = true
    for (const resolve of waiters) resolve()
    waiters.clear()
  }
  if (stream) {
    stream.on('data', (chunk: Buffer | string) => {
      tail = `${tail}${typeof chunk === 'string' ? chunk : chunk.toString('utf8')}`
      if (tail.length > STDERR_TAIL_BYTES) tail = tail.slice(-STDERR_TAIL_BYTES)
    })
    stream.once('end', finish)
    stream.once('close', finish)
    stream.once('error', finish)
  }
  return {
    stderrTail: () => tail,
    stderrSettled: (timeoutMs) => ended ? Promise.resolve() : new Promise<void>((resolve) => {
      const timer = setTimeout(() => { waiters.delete(done); resolve() }, timeoutMs)
      const done = () => { clearTimeout(timer); resolve() }
      waiters.add(done)
    }),
  }
}

function writeJson(socket: Socket, value: Record<string, unknown>): void {
  socket.write(`${JSON.stringify(value)}\n`)
}

async function createProxySession(request: McpSandboxLaunchRequest): Promise<ProxySession> {
  const token = randomUUID()
  const session: ProxySession = {
    token,
    endpoint: '',
    server: createServer(),
    sockets: new Set(),
    request: { ...request, profile: normalizeMcpSandboxProfile(request.profile) },
    closed: false,
    claimed: false,
    cleanup: request.cleanup,
  }
  session.server.on('connection', (socket) => {
    session.sockets.add(socket)
    let input = ''
    socket.on('data', (chunk) => {
      input += chunk.toString('utf8')
      let newline = input.indexOf('\n')
      while (newline >= 0) {
        const line = input.slice(0, newline)
        input = input.slice(newline + 1)
        newline = input.indexOf('\n')
        try {
          const message = JSON.parse(line) as { type?: string; token?: string }
          if (message.type !== 'hello' || message.token !== session.token) {
            writeJson(socket, { type: 'error', error: 'unauthorized sandbox session' })
            socket.destroy()
            return
          }
          // A valid helper owns the session until it exits. Its control socket
          // stays open while it starts and waits for the sandboxed process;
          // this keeps temporary managed-runtime paths present through the
          // Windows AppContainer ACL setup.
          session.claimed = true
          debugLog('mcp', `sandbox descriptor claimed: ${session.request.diagnosticLabel ?? 'unnamed server'} (MCP initialization not yet verified)`)
          if (session.expiryTimer) {
            clearTimeout(session.expiryTimer)
            session.expiryTimer = undefined
          }
          writeJson(socket, {
            type: 'launch',
            protocolVersion: HELPER_PROTOCOL_VERSION,
            command: session.request.command,
            args: session.request.args,
            cwd: session.request.cwd,
            env: session.request.env,
            profile: session.request.profile,
          })
        } catch {
          writeJson(socket, { type: 'error', error: 'invalid sandbox control message' })
          socket.destroy()
          return
        }
      }
    })
    socket.on('close', () => {
      session.sockets.delete(socket)
      // Before authentication, retain only a short startup window. After a
      // helper has claimed the session, the close signal means it has exited,
      // so this is the correct point to release its private files.
      if (session.sockets.size === 0 && !session.closed) {
        setTimeout(() => {
          if (session.sockets.size === 0) void closeSession(session).catch((error) => debugLog('mcp', `sandbox cleanup failed: ${String(error)}`))
        }, 100)
      }
    })
    socket.on('error', () => session.sockets.delete(socket))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      session.server.once('error', reject)
      // The OS avoids occupied and reserved ports, including Windows/Hyper-V
      // exclusions. Publish the descriptor only after the loopback bind succeeds.
      session.server.listen(0, '127.0.0.1', () => {
        session.server.removeListener('error', reject)
        resolve()
      })
    })
    const address = session.server.address()
    if (!address || typeof address === 'string') throw new Error('Sandbox broker did not bind a TCP endpoint')
    session.endpoint = `127.0.0.1:${address.port}`
  } catch (error) {
    await closeSession(session).catch((cleanupError) => debugLog('mcp', `sandbox cleanup failed: ${String(cleanupError)}`))
    throw error
  }
  session.server.on('error', (error) => debugLog('mcp', `sandbox broker failed: ${String(error)}`))
  sessions.set(token, session)
  // This guards only a helper that never reaches authentication. A live MCP
  // server may run indefinitely, so its private runtime paths must not be
  // removed on a fixed timer after it has claimed the session.
  session.expiryTimer = setTimeout(() => {
    if (!session.claimed) {
      debugLog('mcp', `sandbox descriptor expired unclaimed: ${session.request.diagnosticLabel ?? 'unnamed server'}`)
      void closeSession(session).catch((error) => debugLog('mcp', `sandbox cleanup failed: ${String(error)}`))
    }
  }, 30_000)
  return session
}

function closeSession(session: ProxySession): Promise<void> {
  if (session.closing) return session.closing
  session.closed = true
  if (session.expiryTimer) clearTimeout(session.expiryTimer)
  for (const socket of session.sockets) socket.destroy()
  session.closing = (async () => {
    try {
      await new Promise<void>((resolve) => {
        if (!session.server.listening) return resolve()
        session.server.close(() => resolve())
      })
      // Windows releases executable/profile locks shortly after the Job Object
      // terminates its children. Keep every caller waiting for the same cleanup.
      for (let attempt = 0; ; attempt++) {
        try { session.cleanup?.(); break } catch (error) {
          if (attempt >= 20 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          await delay(100)
        }
      }
    } finally { sessions.delete(session.token) }
  })()
  return session.closing
}

export async function getMcpSandboxProxyConfig(request: McpSandboxLaunchRequest): Promise<{ id: string; key: string; command: string; args: string[]; env?: Record<string, string>; cwd?: string }> {
  const session = await createProxySession(request)
  const helper = resolveMcpSandboxHelper()
  if (!helper && !isTestRuntime()) {
    await closeSession(session).catch((error) => debugLog('mcp', `sandbox cleanup failed: ${String(error)}`))
    throw new Error('MCP sandbox helper is unavailable; refusing to launch the server without isolation')
  }
  return {
    id: request.diagnosticLabel ?? session.token,
    key: request.diagnosticLabel ?? session.token,
    command: helper ?? 'nexy-mcp-sandbox-test-double',
    args: ['--control', session.endpoint, '--session', session.token],
  }
}

export async function createSandboxedMcpTransport(request: McpSandboxLaunchRequest): Promise<McpSandboxHandle> {
  const session = await createProxySession(request)
  const helper = resolveMcpSandboxHelper()
  if (!helper && !isTestRuntime()) {
    await closeSession(session).catch((error) => debugLog('mcp', `sandbox cleanup failed: ${String(error)}`))
    throw new Error('MCP sandbox helper is unavailable; refusing to launch the server without isolation')
  }
  const transport = new StdioClientTransport({
    command: helper ?? 'nexy-mcp-sandbox-test-double',
    args: ['--control', session.endpoint, '--session', session.token],
    env: helperEnvironment(),
    stderr: 'pipe',
  })
  // Client error handling can begin closing before the broker is asked to close.
  // The SDK clears its process reference before its asynchronous termination
  // finishes, so every caller must await that first close before removing files.
  const closeTransport = transport.close.bind(transport)
  let transportClosing: Promise<void> | undefined
  transport.close = () => transportClosing ??= Promise.resolve().then(closeTransport)
  return {
    transport,
    ...captureStderr(transport),
    status: { status: 'starting', backend: process.platform, helperVersion: `protocol-${HELPER_PROTOCOL_VERSION}` },
    close: async () => {
      try { await transport.close() } catch { /* transport teardown is best effort */ }
      await closeSession(session)
    },
  }
}

export function getMcpSandboxSessionCount(): number {
  return sessions.size
}

export async function shutdownMcpSandboxBroker(): Promise<void> {
  await Promise.all([...sessions.values()].map(closeSession))
}
