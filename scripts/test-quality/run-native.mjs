import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { validateNativeReport } from './native-report.mjs'

const require = createRequire(import.meta.url)
mkdirSync('reports/native', { recursive: true })
rmSync('reports/native/tests.json', { force: true })
const diagnostics = spawnSync(process.execPath, ['scripts/test-quality/native-diagnostics.mjs'], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
writeFileSync('reports/native/diagnostics.log', `${diagnostics.stdout ?? ''}\n${diagnostics.stderr ?? ''}`)
if (diagnostics.error || diagnostics.status !== 0) {
  console.error(diagnostics.error?.message ?? 'Native diagnostics failed; see reports/native/diagnostics.log')
  process.exit(1)
}
const child = spawnSync(require('electron'), ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.native.config.ts', '--reporter=default', '--reporter=json', '--outputFile.json=reports/native/tests.json'], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 300000,
})
writeFileSync('reports/native/tests.log', `${child.stdout ?? ''}\n${child.stderr ?? ''}`)
process.stdout.write(child.stdout ?? '')
process.stderr.write(child.stderr ?? '')
if (child.error || child.status !== 0) {
  console.error(child.error?.message ?? `Native tests exited with ${child.status}`)
  process.exitCode = 1
} else {
  try { validateNativeReport(JSON.parse(readFileSync('reports/native/tests.json', 'utf8'))) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
