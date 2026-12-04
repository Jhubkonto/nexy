import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mutations, replaceExactlyOnce } from './regression-mutations.mjs'

const directory = resolve('reports/regressions')
mkdirSync(directory, { recursive: true })
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const originals = new Map(mutations.map(({ file }) => [file, digest(file)]))
const results = []

function run(name, tests, mutation) {
  const report = resolve(directory, `${name}.json`)
  const marker = resolve(directory, `${name}.applied.json`)
  const diagnosticsFile = resolve(directory, `${name}.diagnostics.json`)
  rmSync(report, { force: true })
  rmSync(marker, { force: true })
  rmSync(diagnosticsFile, { force: true })
  const env = { ...process.env }
  delete env.NEXY_TEST_MUTATION
  delete env.NEXY_TEST_MUTATION_MARKER
  env.NEXY_TEST_DIAGNOSTICS = diagnosticsFile
  if (mutation) Object.assign(env, { NEXY_TEST_MUTATION: mutation.name, NEXY_TEST_MUTATION_MARKER: marker })
  const child = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.regressions.config.ts', '--maxWorkers=2', '--reporter=json', '--reporter=./scripts/test-quality/regression-reporter.mjs', `--outputFile=${report}`, ...tests], { env, encoding: 'utf8', windowsHide: true, timeout: 120000 })
  writeFileSync(resolve(directory, `${name}.log`), `${child.stdout ?? ''}\n${child.stderr ?? ''}`)
  if (child.error || child.signal || !existsSync(report)) throw new Error(`${name}: runner failed; see reports/regressions/${name}.log`)
  const data = JSON.parse(readFileSync(report, 'utf8'))
  const diagnostics = JSON.parse(readFileSync(diagnosticsFile, 'utf8'))
  if (diagnostics.unhandledErrors.length || diagnostics.reason === 'interrupted') throw new Error(`${name}: runner reported unhandled errors or an interrupted run`)
  if (!data.numTotalTests || data.numRuntimeErrorTestSuites) throw new Error(`${name}: empty run or setup error`)
  const failures = data.testResults.flatMap((suite) => suite.assertionResults.filter((test) => test.status === 'failed'))
  if (data.testResults.some((suite) => suite.status === 'failed' && !suite.assertionResults.some((test) => test.status === 'failed'))) throw new Error(`${name}: suite failed without an assertion result`)
  if (!mutation) {
    if (child.status !== 0 || !data.success || failures.length) throw new Error('Unmodified regression baseline failed')
    console.log(`Baseline: ${data.numPassedTests} tests passed`)
    return
  }
  const applied = existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).name === mutation.name
  const assertionFailures = failures.filter((test) => test.failureMessages.some((message) => /AssertionError:/.test(message)))
  const unexpectedFailures = failures.filter((test) => !test.failureMessages.every((message) => /AssertionError:/.test(message)))
  const detected = applied && child.status === 1 && assertionFailures.length > 0 && unexpectedFailures.length === 0
  results.push({ name: mutation.name, file: mutation.file, applied, detected, assertionFailures: assertionFailures.map((test) => test.fullName) })
  console.log(`${detected ? 'Detected' : 'FAILED'}: ${mutation.name}`)
}

try {
  for (const mutation of mutations) replaceExactlyOnce(readFileSync(mutation.file, 'utf8'), mutation)
  run('baseline', [...new Set(mutations.flatMap(({ tests }) => tests))])
  for (const [index, mutation] of mutations.entries()) run(`mutation-${index + 1}`, mutation.tests, mutation)
  if (results.length !== mutations.length || results.some(({ detected }) => !detected)) process.exitCode = 1
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  for (const [file, hash] of originals) {
    if (digest(file) !== hash) { console.error(`Production file changed during regression run: ${file}`); process.exitCode = 1 }
  }
  writeFileSync(resolve(directory, 'summary.json'), JSON.stringify({ success: process.exitCode !== 1 && results.length === mutations.length, results }, null, 2) + '\n')
}
