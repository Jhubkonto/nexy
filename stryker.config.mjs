export default {
  testRunner: 'vitest',
  plugins: [new URL('./tooling/mutation/node_modules/@stryker-mutator/vitest-runner/dist/src/index.js', import.meta.url).href],
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },
  mutate: [
    'src/main/provider-resilience.ts',
    'src/main/token-counting.ts',
    'src/renderer/hooks/chat-turn-reducer.ts',
  ],
  concurrency: 2,
  reporters: ['clear-text', 'progress', 'json', 'html'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  thresholds: { high: 80, low: 60, break: 0 },
  timeoutMS: 10000,
  dryRunTimeoutMinutes: 10,
  ignorePatterns: ['android', 'dist', 'release', 'reports', '.nexy-remediation', '.playwright-mcp', 'tooling'],
  cleanTempDir: 'always',
}
