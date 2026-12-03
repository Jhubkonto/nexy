import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolveProjectPath } from '../project-paths'

const temporaryRoots: string[] = []
afterEach(() => { for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('project file confinement', () => {
  it('checks existing targets, new parents, multiple roots and traversal', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexy-paths-'))
    temporaryRoots.push(root)
    const project = join(root, 'project')
    const outside = join(root, 'outside')
    mkdirSync(project)
    mkdirSync(outside)
    writeFileSync(join(project, '..notes'), 'allowed')
    expect(resolveProjectPath([project], '..notes', true)).toBe(join(project, '..notes'))
    expect(resolveProjectPath([project], 'new/file.md')).toBe(join(project, 'new/file.md'))
    expect(resolveProjectPath([project], '../outside')).toBeNull()
    expect(resolveProjectPath([project], outside)).toBeNull()
    expect(resolveProjectPath([project, outside], outside)).toBe(outside)
    symlinkSync(outside, join(project, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(resolveProjectPath([project], 'escape')).toBeNull()
    expect(resolveProjectPath([project], 'escape/new.md')).toBeNull()
    expect(resolveProjectPath([project], 'escape/new/child.md')).toBeNull()
    expect(resolveProjectPath([project], 'escape', true)).toBeNull()
    const allowed = join(project, 'allowed')
    mkdirSync(allowed)
    symlinkSync(allowed, join(project, 'changing-link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(resolveProjectPath([project], 'changing-link/file.md')).toBe(join(allowed, 'file.md'))
    unlinkSync(join(project, 'changing-link'))
    symlinkSync(outside, join(project, 'changing-link'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(resolveProjectPath([project], 'changing-link/file.md')).toBeNull()
  })
})
