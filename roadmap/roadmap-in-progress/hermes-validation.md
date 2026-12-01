---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/cli-adapters/hermes-acp.ts
  - src/main/cli-detection.ts
  - src/main/__tests__/hermes-acp.test.ts
status: In progress
---

# Hermes ACP acceptance

## Remaining work

- On real Hermes installations, test absent/unsupported ACP, missing credentials, readiness
  timeout/failure, profile discovery, and recheck after setup. Record versions and results.
- Verify text/thinking/tool chronology, bounded tool output, stable tool IDs, single final
  persistence, and reopened desktop/paired-Android timeline equivalence.
- Verify fresh sessions between user turns, transcript continuity under the current history
  policy, conversation isolation, profile/model/cwd changes, imports, and forks.
- Exercise allow/deny/dismiss/timeout, stale or duplicate approval responses, cancellation
  while awaiting permission, workspace/additional-directory limits, and approved MCP exposure.
- Test cancellation during text/thinking/commands, process crashes before and after possible
  side effects, unknown/malformed ACP traffic, shutdown, emergency stop, and orphan cleanup.
- Record the real-project acceptance decision before proposing ACP work for another backend.

## Verification evidence

The ACP adapter, readiness checks, profile discovery/model groups, normalized event routing,
and automated ACP tests are implemented. The original pilot's live acceptance record is not
present. Its same-session-per-conversation requirement was superseded: Nexy starts a fresh
Hermes session per user turn. The maintained
[Hermes contract](../../docs/architecture/hermes-acp.md) owns current behavior.
