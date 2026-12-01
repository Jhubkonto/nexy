---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/automated-workflow-executor.ts
  - src/main/chat-handlers.ts
  - src/main/tools.ts
  - src/main/rating-handlers.ts
  - android/app/src/main/java/io/nexy/android/ui
status: In progress
---

# Desktop and Android parity validation

## Remaining work

- Validate persisted workflow templates/runs on both clients: generate on Android, review
  on desktop, gated and automatic runs, dependency output handoff, failure/retry/skip/abort,
  restart recovery, and disabled execution when desktop is unreachable.
- Check workflow-mode changes and chat-mode overrides across reconnect and restart. Identify
  any remaining Android editing gap for `cliModeOverride`; implement it only after confirming
  the current command payload and picker behavior.
- On device, exercise debrief/quiz/teach-back artifact generation, version selection/export,
  completion badge persistence, slash-command selection, and rated-conversation retrieval.
- Reproduce rapid resend during pending CLI approval, including reconnect and navigation;
  verify the client send gate, one active turn per conversation, queued approval identity,
  dismissal, timeout, and process-exit cleanup.
- Inspect remote workspace browsing/selection and project/agent settings on Android for
  stale loading, inaccessible directories, dirty-save behavior, and disconnected gating.
- Assess dynamic user-defined CLI command discovery and cross-turn plan/execute support as
  separate follow-ups. Preserve backend-native mode/approval flags and the current history
  policy; do not assume that resuming a native session is equivalent to Nexy continuity.

## Verification evidence

The Round 5/6/8 records mixed implementation history with retired Code Changes flows.
Current automated workflow services, artifact cards, completion fields, ratings, remote
explorer, and chat-mode plumbing are present. Migration 89 removes the report/patch workflow.
The CLI approval defect record reported server guards, approval queue, and cleanup implemented;
its live client-gate reproduction remained open. Device acceptance for the scenarios above
has not been established by this documentation cleanup.
