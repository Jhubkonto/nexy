import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import yaml from 'js-yaml'

const slash = (value) => value.replaceAll('\\', '/')
const external = (url) => /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)
const textOf = (node) => node.value ?? node.children?.map(textOf).join('') ?? ''
const visit = (node, fn) => { fn(node); node.children?.forEach((child) => visit(child, fn)) }
const slug = (value) => value.toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{M}\p{N}\p{Pc}\-\s]/gu, '').replace(/\s/g, '-')

/** Also accepts an explicit inventory for isolated checker tests. */
export function checkDocumentation(root, inventory) {
  const files = inventory ?? [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' }).split('\0'))]
    .filter((file) => file && existsSync(path.join(root, file)))
  const errors = []
  const documents = new Map()
  for (const file of files) {
    const raw = readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')
    const front = raw.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
    let metadata = {}
    try { if (front) metadata = yaml.load(front[1]) ?? {} } catch (error) { errors.push(`${file}: invalid metadata: ${error.message}`) }
    const body = front ? raw.slice(front[0].length) : raw
    const tree = unified().use(remarkParse).use(remarkGfm).parse(body)
    const anchors = new Set()
    const definitions = new Map()
    const links = []
    const occurrences = new Map()
    visit(tree, (node) => {
      if (node.type === 'heading') {
        const base = slug(textOf(node))
        let id = base
        let count = occurrences.get(base) ?? 0
        while (anchors.has(id)) id = `${base}-${++count}`
        occurrences.set(base, count)
        anchors.add(id)
      }
      if (node.type === 'html') {
        for (const match of node.value.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)) anchors.add(match[1])
      }
      if (node.type === 'definition') definitions.set(node.identifier.toLowerCase(), node.url)
      if (node.type === 'link' || node.type === 'image') links.push(node.url)
    })
    visit(tree, (node) => {
      if (node.type === 'linkReference' || node.type === 'imageReference') {
        const url = definitions.get(node.identifier.toLowerCase())
        if (url) links.push(url)
        else errors.push(`${file}: missing reference definition ${node.identifier}`)
      }
    })
    documents.set(slash(file), { metadata, anchors, links, body })
  }
  const graph = new Map()
  for (const [file, doc] of documents) {
    const edges = []
    for (const url of doc.links) {
      if (external(url)) continue
      let decoded
      try { decoded = decodeURIComponent(url) } catch { errors.push(`${file}: invalid URL ${url}`); continue }
      const [pathname, fragment] = decoded.split('#', 2)
      const clean = pathname.split('?', 1)[0]
      const absolute = clean ? path.resolve(root, path.dirname(file), clean) : path.join(root, file)
      const target = slash(path.relative(root, absolute))
      if (target.startsWith('../') || path.isAbsolute(target)) { errors.push(`${file}: link leaves repository: ${url}`); continue }
      if (!existsSync(absolute)) { errors.push(`${file}: missing link target ${url}`); continue }
      const linked = statSync(absolute).isDirectory() ? `${target}/README.md` : target
      if (documents.has(linked)) {
        edges.push(linked)
        if (fragment && !documents.get(linked).anchors.has(fragment)) errors.push(`${file}: missing anchor ${url}`)
      } else if (fragment && /\.md$/i.test(linked)) errors.push(`${file}: Markdown target absent from inventory: ${url}`)
    }
    graph.set(file, edges)
    // Legal notices and decision records retain their own historical formats.
    const exempt = file === 'THIRD_PARTY_NOTICES.md' || file.startsWith('docs/licenses/') || /^docs\/adr\/\d/.test(file) || file.startsWith('.github/')
    if (!exempt) {
      const m = doc.metadata
      if (typeof m.maintainer !== 'string' || !m.maintainer.trim()) errors.push(`${file}: missing maintainer metadata`)
      const verified = typeof m.last_verified === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.last_verified) ? new Date(m.last_verified) : null
      if (!verified || Number.isNaN(verified.getTime()) || verified.toISOString().slice(0, 10) !== m.last_verified) errors.push(`${file}: missing or invalid last_verified date (use a quoted YYYY-MM-DD)`)
      if (!Array.isArray(m.sources) || !m.sources.length) errors.push(`${file}: missing sources metadata`)
      else for (const source of m.sources) {
        if (typeof source !== 'string' || path.isAbsolute(source) || source.split(/[\\/]/).includes('..') || !existsSync(path.join(root, source))) errors.push(`${file}: missing or invalid source ${source}`)
      }
    }
    if (file.startsWith('roadmap/') && file !== 'roadmap/README.md') {
      const status = doc.metadata.status
      const expectedFolder = status === 'In progress' ? /^(?:roadmap\/roadmap-in-progress\/|roadmap\/bugs\/bug-in-progress\/)/ : /^(?:roadmap\/roadmap-new\/|roadmap\/bugs\/bug-new\/)/
      if (!['Proposed', 'Deferred', 'In progress'].includes(status) || !expectedFolder.test(file)) errors.push(`${file}: status/folder mismatch (${status ?? 'missing status'})`)
      for (const heading of ['Remaining work', 'Verification evidence']) {
        if (!new RegExp(`^## ${heading}\\n+\\S`, 'm').test(doc.body)) errors.push(`${file}: missing ${heading} section`)
      }
    }
  }
  const reached = new Set()
  const walk = (file) => { if (reached.has(file)) return; reached.add(file); (graph.get(file) ?? []).forEach(walk) }
  if (!documents.has('docs/README.md')) errors.push('Missing documentation index docs/README.md')
  walk('docs/README.md')
  for (const file of documents.keys()) {
    if (!file.startsWith('.github/') && !reached.has(file)) errors.push(`${file}: unreachable from docs/README.md`)
  }
  return { errors, count: documents.size }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const result = checkDocumentation(root)
  if (result.errors.length) { console.error(result.errors.join('\n')); process.exitCode = 1 }
  else console.log(`Documentation checks passed (${result.count} Markdown files).`)
}
