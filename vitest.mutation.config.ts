import { defineConfig } from 'vitest/config'
import base from './vitest.config'
import { mutationTests } from './scripts/test-quality/mutation-scope.mjs'

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    projects: base.test!.projects!.flatMap((project) => {
      if (typeof project !== 'object') throw new Error('Expected inline test project')
      const include = mutationTests[String(project.test?.name)]
      return include ? [{ ...project, test: { ...project.test, include } }] : []
    }),
  },
})
