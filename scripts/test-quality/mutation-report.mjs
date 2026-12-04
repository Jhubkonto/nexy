import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import config from '../../stryker.config.mjs'
import { mutationEvidence, validateMutationEvidence } from './mutation-inputs.mjs'

const baselinePath = 'scripts/test-quality/mutation-baseline.json'
const statuses = ['Killed', 'Survived', 'NoCoverage', 'Timeout', 'CompileError', 'RuntimeError', 'Ignored', 'Pending']

export function fingerprint(file, mutant) {
  return createHash('sha256').update(JSON.stringify([file, mutant.location, mutant.mutatorName, mutant.replacement])).digest('hex')
}

export function analyzeMutations(report, baseline, expectedModules = []) {
  if (!report.files || !Object.keys(report.files).length) throw new Error('Empty mutation report')
  if (!Object.values(report.files).some(({ mutants }) => mutants.length)) throw new Error('Mutation report contains no mutations')
  if (!Number.isInteger(baseline.requiredCleanRuns) || baseline.requiredCleanRuns < 2) throw new Error('Baseline requires at least two clean runs')
  const equivalent = new Map((baseline.equivalentMutations ?? []).map((entry) => {
    if (!entry.fingerprint || !entry.reason?.trim()) throw new Error('Equivalent mutations require a fingerprint and reason')
    return [entry.fingerprint, entry.reason]
  }))
  const modules = {}
  const errors = []
  for (const [file, entry] of Object.entries(report.files)) {
    if (!entry.mutants?.length) errors.push(`${file}: module contains no mutations`)
    const counts = Object.fromEntries(statuses.map((status) => [status, 0]))
    const unresolved = []
    let equivalents = 0
    for (const mutant of entry.mutants) {
      if (!statuses.includes(mutant.status)) throw new Error(`Unknown mutation status: ${mutant.status}`)
      counts[mutant.status]++
      const key = fingerprint(file, mutant)
      if (equivalent.has(key)) {
        if (!['Survived', 'NoCoverage'].includes(mutant.status)) errors.push(`${file}: equivalent mutation changed status to ${mutant.status}; review exemption`)
        else equivalents++
        equivalent.delete(key)
        continue
      }
      if (['Survived', 'NoCoverage', 'Timeout', 'RuntimeError', 'Pending'].includes(mutant.status)) unresolved.push({ fingerprint: key, status: mutant.status, line: mutant.location.start.line, replacement: mutant.replacement })
    }
    // Timeouts are reported separately and never credited as detected defects.
    const denominator = counts.Killed + counts.Survived + counts.NoCoverage + counts.Timeout + counts.RuntimeError + counts.Pending - equivalents
    const score = denominator > 0 ? 100 * counts.Killed / denominator : null
    modules[file] = { score, counts, equivalentMutations: equivalents, unresolved }
    const reviewed = baseline.modules[file]
    for (const status of ['Timeout', 'RuntimeError', 'Pending']) {
      if (counts[status]) errors.push(`${file}: ${counts[status]} ${status} mutations require a successful rerun`)
    }
    if (!reviewed?.enforce) continue
    if (!reviewed.reviewed || !Number.isInteger(reviewed.cleanRuns) || reviewed.cleanRuns < baseline.requiredCleanRuns) errors.push(`${file}: enforcement requires review and ${baseline.requiredCleanRuns} clean runs`)
    if (!Number.isFinite(reviewed.score) || reviewed.score < 0 || reviewed.score > 100) errors.push(`${file}: invalid baseline score`)
    if (score === null || score < reviewed.score) errors.push(`${file}: mutation score decreased from ${reviewed.score} to ${score}`)
    const accepted = new Map((reviewed.unresolved ?? []).map((entry) => {
      if (typeof entry !== 'object' || !entry.fingerprint || !entry.reason?.trim()) throw new Error(`${file}: accepted mutations require a fingerprint and behavioral reason`)
      return [entry.fingerprint, entry.reason]
    }))
    for (const survivor of unresolved) if (!accepted.has(survivor.fingerprint)) errors.push(`${file}:${survivor.line}: new ${survivor.status} mutation requires review`)
    for (const key of accepted.keys()) if (!unresolved.some((entry) => entry.fingerprint === key)) errors.push(`${file}: stale accepted mutation: ${key}`)
    const invalid = new Map((reviewed.invalidMutations ?? []).map((entry) => {
      if (!entry.fingerprint || !entry.reason?.trim()) throw new Error(`${file}: invalid mutations require a fingerprint and reason`)
      return [entry.fingerprint, entry.reason]
    }))
    for (const mutant of entry.mutants.filter((value) => ['CompileError', 'Ignored'].includes(value.status))) {
      const key = fingerprint(file, mutant)
      if (!invalid.delete(key)) errors.push(`${file}: ${mutant.status} mutation requires review: ${key}`)
    }
    for (const key of invalid.keys()) errors.push(`${file}: stale invalid mutation: ${key}`)
  }
  for (const [file, reviewed] of Object.entries(baseline.modules)) if (reviewed.enforce && !modules[file]) errors.push(`${file}: enforced module missing from report`)
  for (const file of expectedModules) {
    if (!modules[file]?.counts || !Object.values(modules[file].counts).some((count) => count > 0)) errors.push(`${file}: configured module missing or empty in mutation report`)
  }
  for (const key of equivalent.keys()) errors.push(`Stale equivalent mutation exemption: ${key}`)
  return { modules, errors }
}

export function summarizeReport(reportPath = 'reports/mutation/mutation.json', baselineFile = baselinePath) {
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'))
  const summary = analyzeMutations(JSON.parse(readFileSync(reportPath, 'utf8')), baseline, config.mutate)
  mkdirSync('reports/mutation', { recursive: true })
  writeFileSync('reports/mutation/summary.json', JSON.stringify(summary, null, 2) + '\n')
  for (const [file, result] of Object.entries(summary.modules)) {
    console.log(`${file}: ${result.score?.toFixed(2) ?? 'unscored'}% assertion detection; ${JSON.stringify(result.counts)}`)
  }
  const candidate = {
    requiredCleanRuns: baseline.requiredCleanRuns,
    modules: Object.fromEntries(Object.entries(summary.modules).map(([file, result]) => [file, { reviewed: false, enforce: false, cleanRuns: 0, score: result.score, unresolved: result.unresolved.map(({ fingerprint: key }) => ({ fingerprint: key, reason: '' })), invalidMutations: [] }])),
    equivalentMutations: baseline.equivalentMutations,
  }
  writeFileSync('reports/mutation/baseline-candidate.json', JSON.stringify(candidate, null, 2) + '\n')
  if (summary.errors.length) throw new Error(summary.errors.join('\n'))
  return summary
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const reportPath = process.argv[2] ?? 'reports/mutation/mutation.json'
    const record = JSON.parse(readFileSync('reports/mutation/last-successful-run.json', 'utf8'))
    validateMutationEvidence(record, mutationEvidence('npm run check:mutation'), createHash('sha256').update(readFileSync(reportPath)).digest('hex'))
    summarizeReport(reportPath)
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
