---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/renderer/store/app-store.ts
  - src/renderer/components
  - src/main/ws-handlers.ts
  - eslint.config.mjs
status: Deferred
---

# Refactor follow-ups

## Remaining work

- Profile streaming Markdown and long histories before proposing incremental parsing or
  virtualization. Measure committed-subtree rerenders and incomplete code-fence behavior.
- Inventory remaining hand-built dialogs, pane scaffolding, duplicated row mapping and
  broadcast loops; adopt existing primitives in small, behavior-preserving changes.
- Audit silent catches and renderer API failures; make user-visible failures actionable,
  mark intentional best-effort handling, and add an incremental lint ratchet.
- Evaluate a shared WebSocket error wrapper and sender-validation wrappers using failing
  request fixtures. Keep protocol/code-generation work in its separate proposal.
- Consider further state decomposition only with profiling evidence. Current store composition
  already has eight slices. Review theme-specific motion before changing motion tokens;
  the old framer-motion removal and blanket no-motion assumptions are obsolete.
- Consider Android bespoke-screen adoption of shared UI primitives only after confirming
  interaction or maintenance problems; preserve measured layout, focus, and navigation.
- Define retention/pruning for high-frequency tool-call and workflow-run records before
  growth becomes a storage problem. Keep frozen rating snapshots readable after referenced
  agents/skills are removed; verify cascade-delete behavior with the current tests.

## Verification evidence

The previous consistency plans report ConfirmDialog, click-outside helpers, pane primitives,
build-runner/provider routing helpers, generator ViewModels, and acute state/error fixes landed.
The current store and theme tests supersede the old five-slice and universal-motion diagnoses.
Remaining sweeps are deferred until an inventory or profile justifies a concrete batch.
