---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/renderer/slash-commands.ts
  - src/main/context-compression.ts
  - src/main/conversation-compression.ts
status: Proposed
---

# Make `/compact` persist effective context

## Remaining work

- Expose a typed main-process compact operation and preload callback. Reuse the current
  summary format, coverage validation, and history-selection policy; preserve the raw
  transcript for search, export, and conversation history.
- Wire `/compact` to that operation instead of slicing renderer messages. Return summarized
  and retained counts, before/after estimates, and the effective-context result. Show clear
  no-op/error feedback without sending a model prompt or adding a normal user turn.
- Apply an explicitly requested summary on subsequent BYOK and CLI turns even below the
  automatic threshold. Reuse existing reviewed-summary behavior, preserve edited summaries,
  invalidate stale coverage after edit/delete/regenerate, and avoid duplicate summary content.
- Align Context Inspector and slash-command feedback, and provide access to full history
  whenever the UI hides older rows.
- Add slash-command/IPC and context-build regressions for both backend families, repeated
  compaction, short conversations, edited summaries, stale coverage, and failure recovery.

## Verification evidence

Source review: `/compact` in `src/renderer/slash-commands.ts` keeps the last eight non-system
messages in renderer state and posts a local status message. It does not invoke a durable
compression operation. Later requests rebuild context in the main process using the current
continuity and summary policies, independently of that visible slice.

Automatic rolling compression, editable manual summaries, and approved context-recovery
summaries already exist. The former proposal's claim that saved summaries are always ignored
below threshold is obsolete: approved recovery summaries apply on retry even when history fits.
Verify which existing summary path can own explicit compaction before adding another mechanism.
Historical focused tests passed on 2026-08-17; this proposal requires new compact-specific
coverage and subsequent-request payload assertions.
