import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'

if (process.platform !== 'win32') throw new Error('Windows is required for native integration tests')
for (const name of ['NEXY_TEST_MANAGED_NODE_RUNTIME', 'NEXY_TEST_MANAGED_PLAYWRIGHT_RUNTIME']) {
  const value = process.env[name]
  if (!value || !existsSync(value)) throw new Error(`Native integration prerequisite missing: ${name}`)
}
if (!existsSync(resolve('mcp-sandbox/bin/win-x64/mcp-sandbox.exe'))) throw new Error('Build the Windows MCP sandbox helper before native integration tests')
const database = new Database(':memory:')
database.prepare('SELECT 1').get()
database.close()
