import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { arch, release } from 'node:os'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function evidence(command, { excludeFiles = [], includeFile = () => true } = {}) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  const files = [...new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0'))]
    .filter((file) => file && existsSync(file) && !excludeFiles.includes(file) && includeFile(file) &&
      (/^(src|scripts|tooling|fixtures|mcp-sandbox\/src|android\/app\/src)\//.test(file) && /\.(?:[cm]?[jt]sx?|py|rs|kt|json|xml|md|txt)$/.test(file) ||
       /^\.github\/workflows\/.*\.ya?ml$/.test(file) ||
       /^(?:package(?:-lock)?\.json|[^/]*config\.[^/]+|mcp-sandbox\/Cargo\.(?:toml|lock)|android\/(?:.*\.kts|gradle\/.*\.(?:properties|toml)|gradle\.properties))$/.test(file)))
    .sort()
  const hash = createHash('sha256')
  for (const file of files) hash.update(file + '\0').update(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')).update('\0')
  const run = process.env.GITHUB_RUN_ID
  const repository = process.env.GITHUB_REPOSITORY
  return {
    capturedAt: new Date().toISOString(), revision: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain').length > 0,
    inputSha256: hash.digest('hex'), inputFiles: files.length, command,
    ...(excludeFiles.length ? { excludedFromInputHash: excludeFiles } : {}),
    environment: { platform: process.platform, osRelease: release(), arch: arch(), node: process.version },
    ci: run && repository ? { run: `https://github.com/${repository}/actions/runs/${run}`, job: process.env.GITHUB_JOB, attempt: process.env.GITHUB_RUN_ATTEMPT } : null,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = process.argv[2] ?? 'reports/test-quality/environment.json'
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, JSON.stringify(evidence(process.argv.slice(3).join(' ')), null, 2) + '\n')
  console.log(`Validation evidence: ${output}`)
}
