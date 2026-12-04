const requiredFiles = [
  'src/main/__tests__/database.test.ts',
  'src/main/__tests__/managed-node-windows.integration.test.ts',
  'src/main/__tests__/managed-playwright-windows.integration.test.ts',
]

export function validateNativeReport(report) {
  if (!report.success || !report.numPassedTests || report.numFailedTests || report.numPendingTests || report.numTodoTests) {
    throw new Error('Native tests must execute successfully without skipped or pending tests')
  }
  for (const file of requiredFiles) {
    const suites = (report.testResults ?? []).filter((suite) => suite.name.replaceAll('\\', '/').endsWith('/' + file))
    if (suites.length !== 1 || suites[0].status !== 'passed' || !suites[0].assertionResults?.length ||
        suites[0].assertionResults.some((test) => test.status !== 'passed')) {
      throw new Error(`Native suite missing, empty, skipped or unsuccessful: ${file}`)
    }
  }
}
