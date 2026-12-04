import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const mutations = [
  { name: 'duplicate chat events', file: 'src/renderer/hooks/chat-turn-reducer.ts', tests: ['src/renderer/__tests__/chat-turn-reducer.test.ts'], from: 'if (event.sequence <= state.lastSequence) return state', to: 'if (event.sequence < state.lastSequence) return state' },
  { name: 'excessive retries', file: 'src/main/provider-resilience.ts', tests: ['src/main/__tests__/provider-resilience.test.ts'], from: 'MAX_PROVIDER_RETRIES = 3', to: 'MAX_PROVIDER_RETRIES = 30' },
  { name: 'zero retry delay', file: 'src/main/provider-resilience.ts', tests: ['src/main/__tests__/provider-resilience.test.ts'], from: 'await sleep(delayMs)', to: 'await sleep(0)' },
  { name: 'wrong Anthropic credential', file: 'src/main/token-counting.ts', tests: ['src/main/__tests__/token-counting.test.ts'], from: "'x-api-key': key", to: "'x-api-key': 'wrong-key'" },
  { name: 'disabled OpenAI token counting', file: 'src/main/token-counting.ts', tests: ['src/main/__tests__/token-counting.test.ts'], from: "opts.providerName === 'openai' ? countOpenAI(opts)", to: "opts.providerName === 'openai' ? Promise.resolve(null)" },
  { name: 'Git whitespace parsing', file: 'src/main/code-change/git-manager.ts', tests: ['src/main/__tests__/git-manager.test.ts'], from: '.then((r) => r.stdout)', to: '.then((r) => r.stdout.trim())' },
  { name: 'untrusted renderer URL', file: 'src/main/safe-handle.ts', tests: ['src/main/__tests__/safe-handle.test.ts'], from: 'return actual.href === expected', to: 'return true' },
  { name: 'out-of-order thinking completion', file: 'src/renderer/hooks/chat-turn-reducer.ts', tests: ['src/renderer/__tests__/useChat-thinking.test.ts', 'src/renderer/__tests__/chat-turn-reducer.test.ts'], from: 'existing.done || pendingThinkingEnds.delete(event.blockId)', to: 'existing.done' },
  { name: 'credential accepted at expiry', file: 'src/main/credential-vault.ts', tests: ['src/main/__tests__/credential-vault.test.ts'], from: 'row.expires_at > now', to: 'row.expires_at >= now' },
  { name: 'sandbox network defaults allowed', file: 'src/shared/mcp-sandbox.ts', tests: ['src/main/__tests__/mcp-sandbox-profile.test.ts'], from: "managedRuntime ? 'allowed' : input.network === 'allowed' ? 'allowed' : 'blocked'", to: "'allowed'" },
  { name: 'logout retains tokens', file: 'src/main/auth.ts', tests: ['src/main/__tests__/auth.test.ts'], from: `db.prepare("DELETE FROM settings WHERE key IN ('auth_token', 'auth_encrypted', 'auth_user')").run()`, to: '/* deletion removed */' },
  { name: 'token preflight expires early', file: 'src/main/token-counting.ts', tests: ['src/main/__tests__/token-counting.test.ts'], from: '1_500', to: '1_499' },
  { name: 'token preflight does not abort stream', file: 'src/main/token-counting.ts', tests: ['src/main/__tests__/token-counting.test.ts'], from: 'if (opts.conversationId) abortActiveStream(opts.conversationId)', to: '/* abort removed */' },
]

export function replaceExactlyOnce(source, mutation) {
  const count = source.split(mutation.from).length - 1
  if (count !== 1) throw new Error(`${mutation.name}: expected one mutation location, found ${count}`)
  return source.replace(mutation.from, mutation.to)
}

// Used only by vitest.regressions.config.ts. Production files are never edited.
export function regressionPlugin() {
  const name = process.env.NEXY_TEST_MUTATION
  if (!name) return { name: 'regression-baseline' }
  const mutation = mutations.find((entry) => entry.name === name)
  if (!mutation || !process.env.NEXY_TEST_MUTATION_MARKER) throw new Error('Invalid regression mutation configuration')
  return {
    name: 'regression-mutation', enforce: 'pre',
    transform(source, id) {
      if (id.split('?')[0].replaceAll('\\', '/') !== resolve(mutation.file).replaceAll('\\', '/')) return
      const code = replaceExactlyOnce(source, mutation)
      writeFileSync(process.env.NEXY_TEST_MUTATION_MARKER, JSON.stringify({ name, file: mutation.file }))
      return { code, map: null }
    },
  }
}
