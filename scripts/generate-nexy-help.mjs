import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Metadata belongs to the repository, not to the app's topic discovery surface.
export const helpBody = (markdown) => markdown.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n+/, '').trimEnd()

export function renderHelp(content) {
  const escaped = content.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${')
  return `/** Product help source: docs/guides/nexy-help.md. Run npm run generate:help after editing. */\nexport const NEXY_HELP_CONTENT = \`${escaped}\`\n`
}

export function syncHelp(root, check = false) {
  const source = path.join(root, 'docs/guides/nexy-help.md')
  const target = path.join(root, 'src/main/nexy-help.ts')
  const expected = renderHelp(helpBody(readFileSync(source, 'utf8')))
  if (check) return existsSync(target) && readFileSync(target, 'utf8').replace(/\r\n/g, '\n') === expected
  writeFileSync(target, expected)
  return true
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const check = process.argv.includes('--check')
  if (!syncHelp(root, check)) {
    console.error('App help is stale. Run npm run generate:help.')
    process.exitCode = 1
  } else console.log(check ? 'App help matches its Markdown source.' : 'Updated src/main/nexy-help.ts.')
}
