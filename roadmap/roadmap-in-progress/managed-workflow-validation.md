---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/automated-workflow-managed.ts
  - src/main/automated-workflow-executor.ts
  - src/main/artifacts.ts
status: In progress
---

# Managed workflow release validation

## Remaining work

- Run accessibility checks for keyboard navigation, screen readers, focus order, touch
  targets, source selection, content review, diff display, and publication on both clients.
- Validate exact-version content approval, stale dependencies, publish preview/approval,
  changed-file detection, retry/restart, and failure recovery on a real project.
- Define and instrument opt-in product metrics without source/deliverable content; compare
  managed deliverable creation with chat-based creation and record the go/no-go decision.

## Verification evidence

Immutable artifact versions, workflow persistence/execution, source snapshots, review,
staleness, and publication services are implemented. The prior plan's explicit remaining
items were accessibility, opt-in metrics, and product evaluation. The
[automation reference](../../docs/architecture/automation-artifacts-git.md) retains the design.
Manual release acceptance and product evaluation remain open.
