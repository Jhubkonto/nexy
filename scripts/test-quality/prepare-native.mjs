import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import extractZip from 'extract-zip'

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Native CI provisioning requires Windows x64')
const require = createRequire(import.meta.url)
const source = readFileSync('src/main/managed-node.ts', 'utf8')
const version = source.match(/const NODE_VERSION = '([^']+)'/)?.[1]
const checksum = source.match(/x64: \{[\s\S]*?sha256: '([a-f0-9]+)'/)?.[1]
if (!version || !checksum) throw new Error('Could not read the pinned managed Node distribution')
const root = resolve('reports/native/runtime')
mkdirSync(root, { recursive: true })
const response = await fetch(`https://nodejs.org/dist/v${version}/node-v${version}-win-x64.zip`)
if (!response.ok) throw new Error(`Managed Node download failed: ${response.status}`)
const archive = Buffer.from(await response.arrayBuffer())
if (createHash('sha256').update(archive).digest('hex') !== checksum) throw new Error('Managed Node checksum mismatch')
const zip = join(root, 'node.zip')
writeFileSync(zip, archive)
await extractZip(zip, { dir: root })
const browserRoot = join(root, 'chromium')
const playwrightManifest = require.resolve('playwright/package.json')
const playwrightCli = resolve(playwrightManifest, '..', 'cli.js')
const installed = spawnSync(process.execPath, [playwrightCli, 'install', 'chromium'], { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browserRoot }, stdio: 'inherit', windowsHide: true })
if (installed.error || installed.status !== 0) throw new Error('Managed Chromium installation failed')
const entries = {
  NEXY_TEST_MANAGED_NODE_RUNTIME: join(root, `node-v${version}-win-x64`),
  NEXY_TEST_MANAGED_PLAYWRIGHT_RUNTIME: browserRoot,
}
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, Object.entries(entries).map(([name, value]) => `${name}=${value}\n`).join(''))
else console.log(JSON.stringify(entries, null, 2))
