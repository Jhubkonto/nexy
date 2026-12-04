import { evidence } from './evidence.mjs'
import { isMutationInput } from './mutation-scope.mjs'

export function mutationEvidence(command) {
  // Review decisions do not alter Stryker's executed production code or tests.
  // Keep them out of the run-pair hash so approving a baseline cannot invalidate
  // the two runs that justified it. General validation evidence includes them.
  return { ...evidence(command, { includeFile: isMutationInput }), executionScope: 'Configured mutation tests and all production/configuration inputs; general validation hashes every test' }
}

export function validateMutationEvidence(record, current, reportSha256) {
  if (!record?.inputSha256 || record.inputSha256 !== current.inputSha256) throw new Error('Mutation report is stale: execution inputs changed')
  if (!record.reportSha256 || record.reportSha256 !== reportSha256) throw new Error('Mutation report does not match the successful run record')
}
