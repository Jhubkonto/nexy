import { lstatSync, realpathSync } from 'fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'path'

export function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Check both lexical containment and the real target (or nearest existing parent).
 * Broken links fail closed. Call again after any asynchronous approval, just before I/O.
 */
export function resolveProjectPath(roots: string[], requested: string, mustExist = false): string | null {
  for (const root of roots) {
    const candidate = resolve(root, requested)
    if (!isPathInside(resolve(root), candidate)) continue
    try {
      const realRoot = realpathSync(root)
      let probe = candidate
      for (;;) {
        try { lstatSync(probe); break } catch (error) {
          if (mustExist || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          const parent = dirname(probe)
          if (parent === probe) throw error
          probe = parent
        }
      }
      const realProbe = realpathSync(probe)
      if (!isPathInside(realRoot, realProbe)) continue
      return resolve(realProbe, relative(probe, candidate))
    } catch { /* Missing roots and broken links are unavailable. */ }
  }
  return null
}
