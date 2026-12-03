import { stripAnsiEscapes } from '../../shared/ansi'

/** Whitelisted copy only: diagnostics may contain URLs, headers, credentials and prompts. */
export function hermesDiagnosticStatus(line: string): string | undefined {
  const clean = stripAnsiEscapes(line)
  const recovery = /(?:automatic recovery|auto-recovery) cycle\s+(\d{1,3})\/(\d{1,3})/i.exec(clean)
  const retry = /retrying\b.{0,80}?\bin\s+(\d{1,4}(?:\.\d{1,2})?)\s*(?:s\b|seconds?\b)/i.exec(clean)
  if (recovery) return `Hermes connection recovery ${recovery[1]}/${recovery[2]}${retry ? `; retrying in ${retry[1]} seconds` : ''}`
  if (retry) return `Hermes retrying the model connection in ${retry[1]} seconds`
  if (/Retrying request to \/chat\/completions/i.test(clean)) return 'Hermes retrying the model request'
  if (/\b(?:APITimeoutError|ConnectTimeout|ReadTimeout|APIConnectionError|ConnectError)\b|connection (?:error|failed|refused)/i.test(clean)) {
    return 'Hermes model connection failed; waiting for recovery'
  }
  return undefined
}

/** Older Hermes releases sent wait notices on the thought channel without provenance. */
export function hermesThoughtStatus(text: string): string | undefined {
  if (!/^\s*⏳[^\n]*\bretrying\b[^\n]*\b(?:attempt|cycle) \d{1,3}\/\d{1,3}/i.test(text)) return undefined
  return hermesDiagnosticStatus(text)
}
