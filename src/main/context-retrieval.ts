import { readdirSync, realpathSync, statSync } from 'fs'
import { isAbsolute, relative, resolve } from 'path'
import { NEXY_HELP_CONTENT } from './nexy-help'

export const NEXY_ORIENTATION = 'Nexy is a local AI workspace with conversations, projects, agents, skills, a project wiki, artifacts and automation, on desktop and Android. Use only the tools available in this request. Retrieve detailed app help with read_nexy_help when relevant.'

export function readNexyHelp(topic: string): string {
  const sections = NEXY_HELP_CONTENT.split(/(?=^## )/m)
  if (!topic.trim()) return 'Available help topics:\n' + sections.slice(1).map((section) => section.split('\n')[0].replace(/^## /, '')).join('\n')
  const query = topic.toLowerCase().trim()
  const matches = sections.filter((section) => section.split('\n')[0].toLowerCase().includes(query))
  return matches.length ? matches.join('\n') : `No matching topic. ${readNexyHelp('')}`
}

/** Resolve real paths too, so a source's symlink cannot expose another directory. */
export function listProjectDirectory(roots: string[], path = '.', depth = 1, offset = 0, limit = 100): string {
  if (![depth, offset, limit].every(Number.isSafeInteger) || depth < 1 || depth > 3 || offset < 0 || offset > 10000 || limit < 1 || limit > 200) {
    throw new Error('Use depth 1–3, offset 0–10000 and limit 1–200.')
  }
  const inside = (root: string, target: string) => { const rel = relative(root, target); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) }
  for (const root of roots) {
    const candidate = resolve(root, path)
    if (!inside(resolve(root), candidate)) continue
    let directory: string
    try { directory = realpathSync(candidate) } catch { continue }
    if (!inside(realpathSync(root), directory)) throw new Error('Path is outside the project directory')
    if (!statSync(directory).isDirectory()) throw new Error('Path is not a directory')
    const lines: string[] = []
    let seen = 0
    let characters = 0
    let more = false
    const walk = (current: string, remaining: number): void => {
      for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (more) return
        if (seen++ >= offset) {
          const line = relative(directory, resolve(current, entry.name)).replace(/\\/g, '/') + (entry.isDirectory() ? '/' : '')
          if (lines.length >= limit || characters + line.length > 24000) { more = true; return }
          lines.push(line)
          characters += line.length + 1
        }
        if (entry.isDirectory() && !entry.isSymbolicLink() && remaining > 1) walk(resolve(current, entry.name), remaining - 1)
      }
    }
    walk(directory, depth)
    return `Directory: ${directory}\n${lines.join('\n')}\n${more ? `Next offset: ${offset + lines.length}` : 'End of listing'}`
  }
  throw new Error('Directory is unavailable or outside the enabled project sources')
}
