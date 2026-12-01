---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - android/app/src/main/java/io/nexy/android/data
  - src/main/standalone-sync.ts
  - src/main/ws-handlers.ts
status: In progress
---

# Android standalone validation

## Remaining work

- Run Android lint, unit tests, debug assembly, and connected instrumentation with the
  configured SDK; record device, OS, desktop/mobile builds, and command results.
- On device, test airplane-mode launch, local browse/search/edit/delete, durable drafts,
  process death during generation, partial-answer recovery, restart, and reconnect.
- Exercise first pairing, incremental reconnect, duplicate/out-of-order outbox delivery,
  independent edits, same-field conflicts, delete/edit conflicts, and resolution on both peers.
- Measure large-history/attachment snapshots, first-sync time, interrupted chunk transfer,
  damaged-download recovery, and encrypted backup/restore. Verify that keys and pairing
  secrets are absent from exports, logs, outbox records, and snapshots.
- Validate record-level pending/failed/conflicted/stale indicators, accessibility labels,
  direct provider chat and credential handoff, and desktop-only feature gating.
- Reconcile remaining repository-interface extraction and ViewModel migration against
  `WsRepository` call sites before scheduling additional refactors.
- Complete the [rollout gates](../../docs/guides/android-rollout.md), including upgrade and
  rollback rehearsal, before closing this plan.

## Verification evidence

Room, durable outbox, peer sync, conflicts, continuation records, standalone provider chat,
attachment transfer, and backup/recovery paths are present in source. The prior roadmap
reported automated build gates and instrumentation compilation; device execution was pending.
Those historical results do not establish device acceptance. Current behavior and ownership
are in the [sync contract](../../docs/architecture/android-sync-contract.md) and
[standalone guide](../../docs/guides/android-standalone.md). This reconciliation is a source review;
the scenarios above remain open until results are recorded.
