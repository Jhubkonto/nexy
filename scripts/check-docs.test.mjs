import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { checkDocumentation } from './check-docs.mjs'

const metadata = '---\nmaintainer: Repository maintainer\nlast_verified: "2026-12-01"\nsources:\n  - source.ts\n---\n\n'
function fixture(run) {
  const root = mkdtempSync(path.join(tmpdir(), 'nexy-docs-'))
  const files = ['docs/README.md', 'docs/guide.md']
  const put = (file, content) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), content) }
  put('source.ts', '')
  put(files[0], metadata + '# Docs\n\n[Guide](guide.md#same-1)\n\n[Reference][g]\n\n[g]: guide.md#café\n')
  put(files[1], metadata + '# Guide\n\n## Same\n\n## Same\n\n## Café\n\n`[example](missing.md)`\n\n```md\n[example](missing.md)\n```\n')
  try { run({ root, files, put, check: () => checkDocumentation(root, files).errors }) }
  finally { rmSync(root, { recursive: true, force: true }) }
}

test('accepts links, reference links, Unicode and repeated heading anchors; ignores code examples', () => fixture(({ check }) => assert.deepEqual(check(), [])))
test('reports broken targets and anchors', () => fixture(({ put, check }) => {
  put('docs/README.md', metadata + '# Docs\n\n[Bad](absent.md)\n[Guide](guide.md#absent)\n')
  const errors = check()
  assert.ok(errors.some((e) => e.includes('missing link target')))
  assert.ok(errors.some((e) => e.includes('missing anchor')))
}))
test('reports missing metadata, missing sources and unindexed documents', () => fixture(({ put, check }) => {
  put('docs/README.md', metadata + '# Docs\n')
  put('docs/guide.md', '# Guide\n')
  const errors = check()
  for (const text of ['maintainer', 'last_verified', 'sources', 'unreachable']) assert.ok(errors.some((e) => e.includes(text)))
}))
test('rejects invalid source paths', () => fixture(({ put, check }) => {
  put('docs/guide.md', metadata.replace('source.ts', 'missing.ts') + '# Guide\n')
  assert.ok(check().some((e) => e.includes('missing or invalid source')))
}))
test('rejects impossible dates and links outside the repository', () => fixture(({ put, check }) => {
  put('docs/guide.md', metadata.replace('2026-12-01', '2026-02-31') + '# Guide\n\n[Outside](../../outside.md)\n')
  const errors = check()
  assert.ok(errors.some((e) => e.includes('invalid last_verified')))
  assert.ok(errors.some((e) => e.includes('leaves repository')))
}))
test('enforces plan status, folder and remaining work/evidence', () => fixture(({ files, put, check }) => {
  const file = 'roadmap/roadmap-new/plan.md'
  files.push(file)
  put('docs/README.md', metadata + '# Docs\n\n[Guide](guide.md#same)\n[Plan](../' + file + ')\n')
  put(file, metadata.replace('sources:', 'status: In progress\nsources:') + '# Plan\n')
  const errors = check()
  for (const text of ['status/folder', 'Remaining work', 'Verification evidence']) assert.ok(errors.some((e) => e.includes(text)))
  put(file, metadata.replace('sources:', 'status: Deferred\nsources:') + '# Plan\n\n## Remaining work\n\nMeasure the regression.\n\n## Verification evidence\n\nSource review; device run pending.\n')
  assert.deepEqual(check(), [])
}))
