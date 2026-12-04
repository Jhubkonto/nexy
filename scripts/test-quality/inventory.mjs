import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { otherRunner } from './check-discovery.mjs'

const slash = (value) => value.replaceAll('\\', '/')
const baseline = JSON.parse(readFileSync('scripts/test-quality/mutation-baseline.json', 'utf8'))
const reviews = JSON.parse(readFileSync('scripts/test-quality/suite-review.json', 'utf8'))
function currentReview(file, review) {
  if (!review) return { status: 'pending' }
  const hash = createHash('sha256').update(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')).digest('hex')
  return review.sourceSha256 === hash ? review : { ...review, status: 'stale', reason: 'Source changed since assertion review' }
}
const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter((file) => file && existsSync(file)))].map(slash)
const priorities = [
  ['credentials and authorization', /credential|auth|safe-handle|sandbox|security|token-count|provider/i],
  ['persistence', /database|persist|migration|repository|vault|storage/i],
  ['process lifecycle', /process|tool-hooks|defer|runtime|managed-|cli-|resilience/i],
  ['synchronization', /sync|outbox|replay|continuity|chat-turn|snapshot|remote/i],
]
const entries = []
const production = files.filter((file) => (/^src\/(main|renderer|shared|preload)\/.*\.[cm]?[jt]sx?$/.test(file) && !/\/(__tests__|test)\/|\.(test|spec|d)\./.test(file)) || /^android\/app\/src\/main\/.*\.kt$/.test(file) || /^mcp-sandbox\/src\/.*\.rs$/.test(file))
const graph = new Map()
function importPath(file, specifier) {
  if (!specifier.startsWith('.') && !specifier.startsWith('@shared/')) return null
  const base = specifier.startsWith('@shared/') ? resolve('src/shared', specifier.slice(8)) : resolve(dirname(file), specifier)
  const stem = base.replace(/\.js$/, '')
  const imported = [base, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '/index.ts', '/index.tsx'].map((suffix) => stem + suffix)].find((path) => existsSync(path) && /\.[cm]?[jt]sx?$/.test(path))
  return imported ? slash(relative(resolve('.'), imported)) : null
}
function runtimeImports(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const imports = new Set()
  function add(value) { const path = importPath(file, value); if (path) imports.add(path) }
  function visit(node) {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) add(node.moduleSpecifier.text)
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) add(node.moduleSpecifier.text)
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require') && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) add(node.arguments[0].text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...imports]
}
for (const file of production.filter((path) => /\.[cm]?[jt]sx?$/.test(path))) graph.set(file, runtimeImports(file, readFileSync(file, 'utf8')))
for (const file of files) {
  if (!/\.(?:test|spec)\.(?:[cm]?[jt]sx?|py)$/.test(file) && !(/^android\/app\/src\/(test|androidTest)\//.test(file) && /Test\.kt$/.test(file)) && !(/^mcp-sandbox\/src\/.*\.rs$/.test(file) && /#\[test\]/.test(readFileSync(file, 'utf8')))) continue
  const text = readFileSync(file, 'utf8')
  const contracts = []
  const imports = new Set()
  if (file.endsWith('.kt')) {
    // Kotlin names are contract labels; source entrypoints need review in Android Studio.
    for (const match of text.matchAll(/@Test[\s\S]*?fun\s+(?:`([^`]+)`|([\w]+))\s*\(/g)) contracts.push(match[1] ?? match[2])
  } else if (file.endsWith('.rs')) {
    imports.add(file)
    for (const match of text.matchAll(/#\[test\]\s*fn\s+(\w+)/g)) contracts.push(match[1])
  } else if (file.endsWith('.py')) {
    for (const match of text.matchAll(/def (test_\w+)\(/g)) contracts.push(match[1])
  } else {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const addImport = (specifier) => {
      const imported = importPath(file, specifier)
      if (imported) {
        const path = imported
        if (!path.includes('__tests__') && !path.includes('/test/') && !/\.(?:test|spec)\./.test(path)) imports.add(path)
      }
    }
    const visit = (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) addImport(node.moduleSpecifier.text)
      if (ts.isCallExpression(node)) {
        const expression = node.expression.getText(source)
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) addImport(node.arguments[0].text)
        if (/^(it|test)(\.|$)/.test(expression) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) contracts.push(node.arguments[0].text)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  const entrypoints = [...new Set([...imports, ...(reviews.tests[file]?.entrypoints ?? [])])].sort()
  const priority = priorities.find(([, pattern]) => pattern.test([file, ...entrypoints].join(' ')))?.[0] ?? (file.includes('renderer') ? 'UI behavior' : 'other behavior')
  entries.push({
    file, runner: file.endsWith('.rs') ? 'Rust unit tests' : otherRunner(file) ?? (file.startsWith('scripts/') ? 'Node scripts' : 'Vitest'), priority,
    productionEntrypoints: entrypoints, behavioralContracts: [...new Set(contracts)],
    mutationReview: entrypoints.map((path) => ({ file: path, reviewed: baseline.modules[path]?.reviewed === true, enforced: baseline.modules[path]?.enforce === true })),
    assertionReview: currentReview(file, reviews.tests[file]),
  })
}
const rank = (entry) => [...priorities.map(([name]) => name), 'other behavior', 'UI behavior'].indexOf(entry.priority)
entries.sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file))
mkdirSync('reports/test-quality', { recursive: true })
const reachableByTest = new Map(entries.map((entry) => {
  const visited = new Set()
  const queue = [...entry.productionEntrypoints]
  while (queue.length) {
    const path = queue.pop()
    if (visited.has(path)) continue
    visited.add(path)
    queue.push(...(graph.get(path) ?? []))
  }
  return [entry.file, visited]
}))
const productionModules = production.map((file) => {
  const direct = entries.filter((entry) => entry.productionEntrypoints.includes(file)).map((entry) => entry.file)
  const reachable = entries.filter((entry) => reachableByTest.get(entry.file).has(file)).map((entry) => entry.file)
  return { file, directlyImportedBy: direct, transitivelyReachableBy: reachable, review: currentReview(file, reviews.productionModules[file]) }
})
writeFileSync('reports/test-quality/inventory.json', JSON.stringify({
  testFiles: entries.length,
  extraction: 'Static imports and declared labels are review candidates, not coverage. Transitive paths can be mocked or type-only. Kotlin entrypoints, Python imports and dynamic labels require manual review.',
  entries, productionModules,
  review: { reviewedTests: entries.filter((entry) => entry.assertionReview.status === 'reviewed').length, pendingTests: entries.filter((entry) => entry.assertionReview.status !== 'reviewed').length,
    productionModules: productionModules.length, reviewedModules: productionModules.filter((entry) => entry.review.status === 'reviewed').length,
    modulesWithoutImportCandidates: productionModules.filter((entry) => !entry.transitivelyReachableBy.length).length },
}, null, 2) + '\n')
console.log(`Inventoried ${entries.length} test files in reports/test-quality/inventory.json`)
