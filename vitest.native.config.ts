import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    name: 'native',
    include: [
      'src/main/__tests__/*.integration.test.ts',
      'src/main/__tests__/database.test.ts'
    ],
    environment: 'node',
    maxWorkers: 1,
    testTimeout: 60000,
    hookTimeout: 60000,
    // Load the actual better-sqlite3 binary using Electron's ABI.
    setupFiles: ['src/test/setup-native.ts']
  },
  resolve: { alias: { '@shared': resolve('src/shared') } }
})
