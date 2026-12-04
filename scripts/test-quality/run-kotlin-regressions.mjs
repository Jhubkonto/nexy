import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join, resolve } from 'node:path'
import { replaceExactlyOnce } from './regression-mutations.mjs'

// Replay pure Kotlin security defects against the actual JUnit tests, using
// dependencies already resolved by :app:testDebugUnitTest. No production edits.
const versions = readFileSync('android/gradle/libs.versions.toml', 'utf8')
const version = (name) => versions.match(new RegExp(`^${name} = "([^"]+)"`, 'm'))?.[1]
const caches = [...new Set([process.env.GRADLE_USER_HOME, resolve('reports/gradle-cache'), join(homedir(), '.gradle')].filter(Boolean))]
function artifact(group, name, selectedVersion, extension = 'jar') {
  for (const cache of caches) {
    const root = join(cache, 'caches/modules-2/files-2.1', group, name)
    if (!existsSync(root)) continue
    const choices = selectedVersion ? [selectedVersion] : readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const choice of choices) {
      const directory = join(root, choice)
      if (!existsSync(directory)) continue
      for (const hash of readdirSync(directory)) {
        const path = join(directory, hash, `${name}-${choice}.${extension}`)
        if (existsSync(path)) return path
      }
    }
  }
  throw new Error(`Missing ${group}:${name}:${selectedVersion ?? 'installed version'}; run Android unit tests first or set GRADLE_USER_HOME`)
}
const directory = resolve('reports/kotlin-regressions')
mkdirSync(directory, { recursive: true })
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java'
const base = 'android/app/src/'
const main = base + 'main/java/io/nexy/android/security/'
const tests = base + 'test/java/io/nexy/android/security/'
const sources = [main + 'AppLockSession.kt', main + 'NotificationPrivacy.kt', tests + 'AppLockSessionTest.kt', tests + 'NotificationPrivacyTest.kt']
const originals = new Map(sources.map((path) => [path, readFileSync(path, 'utf8')]))
const mutants = [
  { name: 'app lock accepts an expired session at 60000ms', file: main + 'AppLockSession.kt', from: 'elapsedRealtime() - it >= TIMEOUT_MS', to: 'elapsedRealtime() - it > TIMEOUT_MS' },
  { name: 'protected notifications permit approval actions', file: main + 'NotificationPrivacy.kt', from: 'get() = !protected', to: 'get() = true' },
]
const records = []
try {
  const compiler = artifact('org.jetbrains.kotlin', 'kotlin-compiler-embeddable', version('kotlin'))
  const pom = readFileSync(artifact('org.jetbrains.kotlin', 'kotlin-compiler-embeddable', version('kotlin'), 'pom'), 'utf8')
  const compilerDependencies = [...pom.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)].map(([, block]) => artifact(
    block.match(/<groupId>([^<]+)<\/groupId>/)[1], block.match(/<artifactId>([^<]+)<\/artifactId>/)[1], block.match(/<version>([^<]+)<\/version>/)[1],
  ))
  const runtime = [artifact('org.jetbrains.kotlin', 'kotlin-stdlib', version('kotlin')), artifact('org.jetbrains.kotlinx', 'kotlinx-coroutines-core-jvm', version('coroutines')),
    artifact('junit', 'junit', version('junit')), artifact('org.hamcrest', 'hamcrest-core', '1.3'), artifact('org.jetbrains', 'annotations')]
  const compilerClasspath = [compiler, ...compilerDependencies, runtime.at(-1)].join(delimiter)
  for (const [index, mutation] of [null, ...mutants].entries()) {
    const runDirectory = join(directory, String(index))
    mkdirSync(runDirectory, { recursive: true })
    const copied = sources.map((file) => {
      const text = originals.get(file)
      const output = join(runDirectory, basename(file))
      writeFileSync(output, mutation?.file === file ? replaceExactlyOnce(text, mutation) : text)
      return output
    })
    const classes = join(runDirectory, 'classes')
    mkdirSync(classes, { recursive: true })
    const compilation = spawnSync(java, ['-cp', compilerClasspath, 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', '-no-stdlib', '-no-reflect', '-jvm-target', '11', '-classpath', runtime.join(delimiter), '-d', classes, ...copied], { encoding: 'utf8', windowsHide: true, timeout: 120000 })
    writeFileSync(join(runDirectory, 'compile.log'), `${compilation.stdout ?? ''}\n${compilation.stderr ?? ''}`)
    if (compilation.error || compilation.status !== 0) throw new Error(`Kotlin compilation failed; see ${runDirectory}/compile.log`)
    const execution = spawnSync(java, ['-cp', [classes, ...runtime].join(delimiter), 'org.junit.runner.JUnitCore', 'io.nexy.android.security.AppLockSessionTest', 'io.nexy.android.security.NotificationPrivacyTest'], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
    const output = `${execution.stdout ?? ''}\n${execution.stderr ?? ''}`
    writeFileSync(join(runDirectory, 'tests.log'), output)
    if (execution.error || execution.signal) throw new Error(`Kotlin test runner failed for ${mutation?.name ?? 'baseline'}`)
    if (!mutation) {
      if (execution.status !== 0 || !/OK \(18 tests\)/.test(output)) throw new Error('Unmodified Kotlin regression baseline failed')
      console.log('Kotlin baseline: 18 tests passed')
    } else {
      const detected = execution.status === 1 && /Tests run: 18,\s+Failures: [1-9]/.test(output) && /(?:AssertionError|ComparisonFailure)/.test(output) && !/(?:ExceptionInInitializerError|ClassNotFoundException|NoClassDefFoundError)/.test(output)
      records.push({ name: mutation.name, detected })
      console.log(`${detected ? 'Detected' : 'FAILED'}: ${mutation.name}`)
      if (!detected) process.exitCode = 1
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1 }
finally {
  for (const [file, text] of originals) if (readFileSync(file, 'utf8') !== text) { console.error(`Source changed: ${file}`); process.exitCode = 1 }
  writeFileSync(join(directory, 'summary.json'), JSON.stringify({ sources: Object.fromEntries([...originals].map(([file, text]) => [file, createHash('sha256').update(text).digest('hex')])), mutations: records }, null, 2) + '\n')
}
