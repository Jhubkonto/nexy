import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const otherRunner = (file) => {
  if (file === 'scripts/test-quality/android-results.test.py') return 'Python Android report validation'
  if (/^android\/app\/src\/test\/.*Test\.kt$/.test(file)) return 'Android unit tests'
  if (/^android\/app\/src\/androidTest\/.*Test\.kt$/.test(file)) return 'Android instrumentation'
  if (/^src\/main\/__tests__\/managed-(?:node|playwright)-windows\.integration\.test\.ts$/.test(file)) return 'Windows native integrations'
  return null
}
const isTest = (file) => /\.(?:test|spec)\.(?:[cm]?[jt]sx?|py)$/.test(file) || (/^android\/app\/src\/(?:test|androidTest)\//.test(file) && /(?:Test|Spec)\.kt$/.test(file))
const slash = (value) => value.replaceAll('\\', '/')

export function checkInventory(files, discovered, scripts) {
  const errors = []
  const counts = new Map()
  for (const file of discovered) counts.set(file, (counts.get(file) ?? 0) + 1)
  for (const file of files.filter(isTest)) {
    const assigned = otherRunner(file) || (scripts.includes(file) ? 'Node scripts' : null)
    const count = counts.get(file) ?? 0
    if (count > 1 || (assigned && count)) errors.push(`Test assigned to multiple runners: ${file}`)
    if (!count && !assigned) errors.push(`Undiscovered test: ${file}`)
  }
  for (const file of scripts) if (!files.includes(file)) errors.push(`Missing script test: ${file}`)
  return errors
}

export function checkDiscovery() {
  const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter((file) => file && existsSync(file)))].map(slash)
  const discovered = JSON.parse(execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly', '--json'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })).map(({ file }) => slash(relative(resolve('.'), file)))
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  const scriptTests = scripts['test:docs'].split(/\s+/).filter((file) => /\.(?:test|spec)\.mjs$/.test(file))
  const errors = checkInventory(files, discovered, scriptTests)
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(`Discovery verified: ${discovered.length} Vitest files, ${scriptTests.length} Node script files, ${files.filter((file) => isTest(file) && otherRunner(file)).length} files assigned to platform runners`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { checkDiscovery() } catch (error) { console.error(error.message); process.exitCode = 1 }
}
