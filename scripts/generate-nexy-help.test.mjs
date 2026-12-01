import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { helpBody, renderHelp, syncHelp } from './generate-nexy-help.mjs'

test('exports Markdown text intact without repository metadata or interpolation', async () => {
  const text = '# Nexy\n\n## Chat features\n\n`code` ${literal} C:\\project\\file — café\n\n## Android companion app'
  const source = '---\r\nmaintainer: Repository maintainer\r\n---\r\n\r\n' + text.replaceAll('\n', '\r\n') + '\r\n'
  const content = helpBody(source)
  assert.equal(content, text)
  const module = await import('data:text/javascript,' + encodeURIComponent(renderHelp(content)))
  assert.equal(module.NEXY_HELP_CONTENT, text)
})

test('freshness checking detects missing and changed output without rewriting it', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nexy-help-'))
  const source = path.join(root, 'docs/guides/nexy-help.md')
  const target = path.join(root, 'src/main/nexy-help.ts')
  mkdirSync(path.dirname(source), { recursive: true })
  mkdirSync(path.dirname(target), { recursive: true })
  try {
    writeFileSync(source, '# Nexy\n\n## Chat features\n\nOriginal text\n')
    assert.equal(syncHelp(root, true), false)
    assert.equal(existsSync(target), false)
    syncHelp(root)
    assert.equal(syncHelp(root, true), true)
    const previous = readFileSync(target, 'utf8')
    writeFileSync(source, '# Nexy\n\n## Chat features\n\nChanged text\n')
    assert.equal(syncHelp(root, true), false)
    assert.equal(readFileSync(target, 'utf8'), previous)
    syncHelp(root)
    assert.equal(syncHelp(root, true), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
