---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - android/app/src/main/java/io/nexy/android/data/StandaloneChatService.kt
  - android/app/src/main/java/io/nexy/android/data/StandaloneProviderStore.kt
  - android/app/src/main/java/io/nexy/android/data/WsRepository.kt
status: Deferred
---

# Android standalone extensions

## Remaining work

- Evaluate locally saved/exported standalone generator results with explicit ownership,
  synchronization, conflict, and deletion behavior. Keep workspace-writing generators tied
  to desktop execution.
- Evaluate signed/versioned remote model-catalog updates with a bundled offline fallback,
  invalid-update rejection, and consistent model/provider routing.
- Treat Android HTTP MCP support as a separate design requiring credential, network,
  trust, approval, and data-boundary decisions before implementation.
- Inventory integrity checks and read-only recovery, plus local synchronization-duration,
  pending-age, retry/conflict/provider/migration-error diagnostics. Implement gaps and keep
  any external metrics opt-in with a published field/retention policy.

## Verification evidence

These are surviving extensions from the standalone roadmap. Room storage, outbox/sync,
direct provider chat, backup/restore, and local record operations already exist. Remaining
device, migration, soak, and fault-injection checks are in the
[standalone validation plan](../roadmap-in-progress/ANDROID_STANDALONE_ROADMAP.md).
Review current implementations and choose a concrete milestone before starting an extension.
