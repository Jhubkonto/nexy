import { writeFileSync } from 'node:fs'

export default class RegressionReporter {
  onTestRunEnd(_modules, unhandledErrors, reason) {
    writeFileSync(process.env.NEXY_TEST_DIAGNOSTICS, JSON.stringify({
      reason,
      unhandledErrors: unhandledErrors.map(({ name, message }) => ({ name, message })),
    }))
  }
}
