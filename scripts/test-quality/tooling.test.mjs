import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkInventory } from './check-discovery.mjs'
import { replaceExactlyOnce } from './regression-mutations.mjs'
import { analyzeMutations, fingerprint } from './mutation-report.mjs'
import { validateNativeReport } from './native-report.mjs'
import { validateMutationEvidence } from './mutation-inputs.mjs'
import { isMutationInput } from './mutation-scope.mjs'

test('mutation provenance includes selected tests and production but separates unrelated suite reviews', () => {
  for (const file of ['src/main/__tests__/provider-resilience.test.ts', 'src/main/__tests__/token-counting.test.ts', 'src/renderer/__tests__/chat-turn-reducer.test.ts', 'src/main/provider-resilience.ts', 'vitest.mutation.config.ts', 'tooling/mutation/package-lock.json']) assert.equal(isMutationInput(file), true, file)
  for (const file of ['src/main/__tests__/android-handlers.test.ts', 'android/app/src/test/ExampleTest.kt', 'scripts/test-quality/suite-review.json', 'scripts/test-quality/mutation-baseline.json']) assert.equal(isMutationInput(file), false, file)
})

test('mutation acceptance rejects reports from changed inputs or different run records', () => {
  const record = { inputSha256: 'inputs', reportSha256: 'report' }
  assert.doesNotThrow(() => validateMutationEvidence(record, { inputSha256: 'inputs' }, 'report'))
  assert.throws(() => validateMutationEvidence(record, { inputSha256: 'changed tests' }, 'report'), /stale/)
  assert.throws(() => validateMutationEvidence(record, { inputSha256: 'inputs' }, 'old report'), /does not match/)
  assert.throws(() => validateMutationEvidence({}, { inputSha256: 'inputs' }, 'report'), /stale/)
})

test('discovery rejects an omitted shared test and unknown test locations', () => {
  const files = ['src/shared/__tests__/new.test.ts', 'somewhere/hidden.spec.ts']
  assert.deepEqual(checkInventory(files, [], []), files.map((file) => `Undiscovered test: ${file}`))
  assert.deepEqual(checkInventory(files, files, []), [])
})

test('discovery rejects duplicate assignment and does not exempt arbitrary scripts', () => {
  assert.match(checkInventory(['scripts/new.test.mjs'], [], [])[0], /Undiscovered/)
  assert.match(checkInventory(['src/a.test.ts'], ['src/a.test.ts', 'src/a.test.ts'], [])[0], /multiple runners/)
  assert.match(checkInventory([], [], ['scripts/missing.test.mjs'])[0], /Missing/)
})

test('mutations reject changed or ambiguous injection locations', () => {
  const mutation = { name: 'example', from: 'original', to: 'broken' }
  assert.equal(replaceExactlyOnce('original', mutation), 'broken')
  assert.throws(() => replaceExactlyOnce('missing', mutation), /found 0/)
  assert.throws(() => replaceExactlyOnce('original original', mutation), /found 2/)
})

const mutant = (status, line = 1) => ({ status, location: { start: { line, column: 0 }, end: { line, column: 1 } }, replacement: 'false', mutatorName: 'BooleanLiteral' })
const report = (...mutants) => ({ files: { 'module.ts': { mutants } } })
const baseline = { requiredCleanRuns: 2, modules: {}, equivalentMutations: [] }

test('mutation reporting separates invalid, uncovered, surviving and timeout outcomes', () => {
  const summary = analyzeMutations(report(mutant('Killed'), mutant('Timeout', 2), mutant('CompileError', 3), mutant('NoCoverage', 4), mutant('Survived', 5)), baseline)
  assert.equal(summary.modules['module.ts'].score, 25)
  assert.equal(summary.modules['module.ts'].counts.CompileError, 1)
  assert.equal(summary.modules['module.ts'].unresolved.length, 3)
})

test('enforcement rejects score loss, new survivors, missing modules and unreviewed baselines', () => {
  const enforced = { ...baseline, modules: { 'module.ts': { enforce: true, reviewed: true, cleanRuns: 2, score: 100, unresolved: [] } } }
  const errors = analyzeMutations(report(mutant('Survived')), enforced).errors
  assert.equal(errors.length, 2)
  assert.match(errors[0], /decreased/)
  assert.match(errors[1], /requires review/)
  assert.match(analyzeMutations({ files: { 'other.ts': { mutants: [mutant('Killed')] } } }, enforced).errors[0], /missing/)
  enforced.modules['module.ts'].cleanRuns = 1
  assert.match(analyzeMutations(report(mutant('Killed')), enforced).errors[0], /2 clean runs/)
})

test('equivalent mutations require justification and are removed from the denominator', () => {
  const survivor = mutant('Survived', 2)
  const equivalent = { ...baseline, equivalentMutations: [{ fingerprint: fingerprint('module.ts', survivor), reason: 'Identical behavior for all valid inputs' }] }
  assert.equal(analyzeMutations(report(mutant('Killed'), survivor), equivalent).modules['module.ts'].score, 100)
  assert.match(analyzeMutations(report(mutant('Killed')), equivalent).errors[0], /Stale/)
  assert.throws(() => analyzeMutations(report(survivor), { ...baseline, equivalentMutations: [{ fingerprint: 'x' }] }), /require/)
})

test('operational mutation failures cannot be accepted into a clean baseline', () => {
  for (const status of ['Timeout', 'RuntimeError', 'Pending']) {
    const failure = mutant(status)
    const enforced = { ...baseline, modules: { 'module.ts': { enforce: true, reviewed: true, cleanRuns: 2, score: 0,
      unresolved: [{ fingerprint: fingerprint('module.ts', failure), reason: 'Previously accepted' }] } } }
    assert.match(analyzeMutations(report(failure), enforced).errors.join('\n'), /successful rerun/)
  }
})

test('accepted survivors require reasons and cannot silently become stale', () => {
  const survivor = mutant('Survived')
  const reviewed = { enforce: true, reviewed: true, cleanRuns: 2, score: 0, unresolved: [fingerprint('module.ts', survivor)] }
  assert.throws(() => analyzeMutations(report(survivor), { ...baseline, modules: { 'module.ts': reviewed } }), /behavioral reason/)
  reviewed.unresolved = [{ fingerprint: fingerprint('module.ts', survivor), reason: 'Message wording does not affect the documented result' }]
  assert.deepEqual(analyzeMutations(report(survivor), { ...baseline, modules: { 'module.ts': reviewed } }).errors, [])
  assert.match(analyzeMutations(report(mutant('Killed', 2)), { ...baseline, modules: { 'module.ts': reviewed } }).errors.join('\n'), /stale accepted/)
})

test('enforced modules require explicit review of invalid or ignored mutations', () => {
  const invalid = mutant('CompileError', 2)
  const reviewed = { enforce: true, reviewed: true, cleanRuns: 2, score: 100, unresolved: [] }
  const candidate = { ...baseline, modules: { 'module.ts': reviewed } }
  assert.match(analyzeMutations(report(mutant('Killed'), invalid), candidate).errors.join('\n'), /CompileError mutation requires review/)
  reviewed.invalidMutations = [{ fingerprint: fingerprint('module.ts', invalid), reason: 'Changes a required typed argument to an incompatible literal' }]
  assert.deepEqual(analyzeMutations(report(mutant('Killed'), invalid), candidate).errors, [])
  assert.match(analyzeMutations(report(mutant('Killed')), candidate).errors.join('\n'), /stale invalid/)
})

test('configured modules cannot disappear before baseline enforcement is enabled', () => {
  assert.match(analyzeMutations(report(mutant('Killed')), baseline, ['absent.ts']).errors.join('\n'), /configured module missing/)
  const empty = { files: { 'module.ts': { mutants: [mutant('Killed')] }, 'empty.ts': { mutants: [] } } }
  assert.match(analyzeMutations(empty, baseline, ['empty.ts']).errors.join('\n'), /configured module missing or empty/)
})

test('native acceptance requires all three suites and actual passed assertions', () => {
  const complete = {
    success: true, numPassedTests: 3, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
    testResults: ['database.test.ts', 'managed-node-windows.integration.test.ts', 'managed-playwright-windows.integration.test.ts'].map((file) => ({
      name: `C:/workspace/src/main/__tests__/${file}`, status: 'passed', assertionResults: [{ status: 'passed' }],
    })),
  }
  assert.doesNotThrow(() => validateNativeReport(complete))
  assert.throws(() => validateNativeReport({ ...complete, testResults: complete.testResults.slice(0, 1) }), /suite missing/)
  assert.throws(() => validateNativeReport({ ...complete, numPendingTests: 1 }), /without skipped/)
  for (const assertions of [[], [{ status: 'pending' }], [{ status: 'failed' }]]) {
    const partial = structuredClone(complete)
    partial.testResults[1].assertionResults = assertions
    assert.throws(() => validateNativeReport(partial), /suite missing/)
  }
})
