import { defineConfig } from 'vitest/config'
import base from './vitest.config'
import { regressionPlugin } from './scripts/test-quality/regression-mutations.mjs'

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    projects: base.test!.projects!.map((project) => {
      if (typeof project !== 'object') throw new Error('Expected inline test project')
      return { ...project, plugins: [regressionPlugin()] }
    })
  }
})
