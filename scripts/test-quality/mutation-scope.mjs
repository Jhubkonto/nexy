export const mutationTests = {
  main: ['src/main/__tests__/provider-resilience.test.ts', 'src/main/__tests__/token-counting.test.ts'],
  renderer: [
    'src/renderer/__tests__/chat-turn-reducer.test.ts',
    'src/renderer/__tests__/useChat-thinking.test.ts',
    'src/renderer/__tests__/hooks/useChatLiveTurn.test.ts',
  ],
}

const selected = new Set(Object.values(mutationTests).flat())
export function isMutationInput(file) {
  if (['scripts/test-quality/mutation-baseline.json', 'scripts/test-quality/suite-review.json'].includes(file)) return false
  if (/\.(?:test|spec)\.[^/]+$/.test(file) || /^android\/app\/src\/(test|androidTest)\//.test(file)) return selected.has(file)
  return true
}
