import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { arch, release, version } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const directory = resolve('reports/native')
mkdirSync(directory, { recursive: true })
const binary = (path) => ({ path, exists: existsSync(path),
  sha256: existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null })
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const node = process.env.NEXY_TEST_MANAGED_NODE_RUNTIME
const browsers = process.env.NEXY_TEST_MANAGED_PLAYWRIGHT_RUNTIME
const diagnostics = {
  capturedAt: new Date().toISOString(), revision,
  workingTree: execFileSync('git', ['status', '--short'], { encoding: 'utf8' }).trim(),
  os: { release: release(), version: version(), arch: arch() },
  host: { node: process.version, executable: process.execPath, electron: require('electron/package.json').version },
  helper: binary(resolve('mcp-sandbox/bin/win-x64/mcp-sandbox.exe')),
  managedNode: node ? binary(join(node, 'node.exe')) : null,
  managedBrowserRoot: browsers ?? null,
  playwright: require('playwright/package.json').version,
  controls: {},
}
// Persist provisioning details even when a diagnostic control fails.
const save = () => writeFileSync(join(directory, 'environment.json'), JSON.stringify(diagnostics, null, 2) + '\n')
save()
if (node) {
  const control = spawnSync(join(node, 'node.exe'), ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  diagnostics.controls.node = { status: control.status, stdout: control.stdout, stderr: control.stderr, error: control.error?.message }
  save()
}
if (browsers) {
  // Use the same pinned browser, headed mode, and Chromium sandbox as the app.
  // This diagnostic never replaces the helper integration or changes its policy.
  process.env.PLAYWRIGHT_BROWSERS_PATH = browsers
  try {
    const { chromium } = await import('playwright')
    diagnostics.browser = binary(chromium.executablePath())
    const browser = await chromium.launch({ headless: false, chromiumSandbox: true, timeout: 15000 })
    try { diagnostics.controls.chromium = { success: true, version: browser.version() } }
    finally { await browser.close() }
  } catch (error) {
    diagnostics.controls.chromium = { success: false, error: String(error) }
  }
  save()
}
console.log(`Native environment and diagnostic controls: ${join(directory, 'environment.json')}`)
