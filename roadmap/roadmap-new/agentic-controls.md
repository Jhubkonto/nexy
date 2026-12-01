---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/agentic-policy.ts
  - src/main/orchestrator.ts
  - src/main/agent-turn-runner.ts
  - src/shared/types.ts
status: Proposed
---

# Advanced agentic controls and team generation

## Remaining work

- Design structured presets and advanced controls for first-tool use, iteration limits,
  explicit approval overrides, and stop/continue behavior. Preserve compatibility with
  `agenticMode`, `fullAutoApprove`, conversation modes, and existing capability trust rules.
- Assess which provider/CLI policy controls can be enforced at dispatch, with visible blocked
  actions and cancellation. Avoid treating a prompt instruction as an enforcement boundary.
- Evaluate backend-neutral leader/specialist execution, CLI delegation parsing/repair,
  activity visibility, and failure recovery. Recheck current history and budget integration
  before changing orchestration; those paths have changed since the original proposal.
- Add a project-scoped team generator only after defining a reviewable specification,
  preview/validation, existing-agent resolution, and explicit apply behavior. Validate
  leader/team prerequisites, missing backends, depth limits, and partial failures.
- Cover compatibility, approval precedence, tool failures, cancellation, and generated-team
  application with focused tests and a live project acceptance run.

## Verification evidence

`agentic-policy.ts` currently maps legacy flags to normal/autonomous behavior. It does not
implement the old proposal's four named presets and full advanced policy object. The current
orchestrator and agent turn runner have history/context-budget integration; their existence
does not establish the proposed backend-neutral engine or team generator. This proposal
retains the unfinished product work from the former orchestration roadmap without its stale
line numbers, table claims, or implementation recipe.
