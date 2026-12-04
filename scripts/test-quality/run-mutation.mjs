import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { summarizeReport } from './mutation-report.mjs'
import { mutationEvidence } from './mutation-inputs.mjs'

const binary = 'tooling/mutation/node_modules/@stryker-mutator/core/bin/stryker.js'
if (Number(process.versions.node.split('.')[0]) < 22 || !existsSync(binary)) {
  console.error('Mutation testing requires Node 22+ and npm run setup:mutation.')
  process.exitCode = 1
} else {
  const inputs = mutationEvidence('npm run test:mutation ' + process.argv.slice(2).join(' '))
  const previousFile = 'reports/mutation/last-successful-run.json'
  const previous = existsSync(previousFile) ? JSON.parse(readFileSync(previousFile, 'utf8')) : null
  rmSync(previousFile, { force: true })
  mkdirSync('reports/mutation', { recursive: true })
  for (const file of ['mutation.json', 'index.html', 'summary.json', 'baseline-candidate.json']) rmSync(`reports/mutation/${file}`, { force: true })
  writeFileSync('reports/mutation/environment.json', JSON.stringify(inputs, null, 2) + '\n')
  const child = spawnSync(process.execPath, [binary, 'run', 'stryker.config.mjs', ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  if (child.error || child.status !== 0) {
    console.error(child.error?.message ?? `Stryker exited with ${child.status}`)
    process.exitCode = 1
  } else {
    try {
      const summary = summarizeReport()
      if (mutationEvidence(inputs.command).inputSha256 !== inputs.inputSha256) throw new Error('Mutation inputs changed while the run was active')
      const archive = `reports/mutation/runs/${inputs.capturedAt.replaceAll(/[:.]/g, '-')}`
      const record = { ...inputs, summary,
        reportSha256: createHash('sha256').update(readFileSync('reports/mutation/mutation.json')).digest('hex'), archive,
        previousSuccessfulRun: previous?.archive ?? null,
        consecutiveSuccessfulRuns: previous?.inputSha256 === inputs.inputSha256 && previous.environment.node === inputs.environment.node && previous.environment.platform === inputs.environment.platform ? previous.consecutiveSuccessfulRuns + 1 : 1 }
      mkdirSync(archive, { recursive: true })
      for (const file of ['mutation.json', 'index.html', 'summary.json']) copyFileSync(`reports/mutation/${file}`, `${archive}/${file}`)
      writeFileSync(`${archive}/environment.json`, JSON.stringify(record, null, 2) + '\n')
      writeFileSync(previousFile, JSON.stringify(record, null, 2) + '\n')
      console.log(`${record.consecutiveSuccessfulRuns} successful runs with identical inputs; survivor review is required before baseline approval`)
    } catch (error) { console.error(error.message); process.exitCode = 1 }
  }
}
