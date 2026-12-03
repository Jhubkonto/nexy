---
maintainer: Repository maintainer
last_verified: "2026-12-02"
sources:
  - src/main/chat-turn-emitter.ts
  - src/main/active-chat-turns.ts
  - src/main/__tests__/active-chat-turns.test.ts
  - src/renderer/components/chat/ChatMessages.tsx
  - android/app/src/main/java/io/nexy/android/ui/chat
---

# Resumable chat timeline

Chat content is displayed immediately on desktop and Android, without a typewriter reveal
queue or frame drain. Timeline ordering and replay are independent of visual style.
Classic permits theme-specific loading/connection cues and limited navigation motion;
8-bit keeps static presentation except the explicitly supported loading cues. System
reduced-motion settings suppress motion. See the theme-motion tests and UI baseline.

Every persisted desktop message receives a per-conversation `timeline_order` value.
Migration 81 deterministically backfills existing rows by timestamp and insertion
order; a database trigger assigns the next ordinal for new legacy insert paths. Desktop
history readers use this ordinal with timestamp and ID tie-breaking. Android Room stores
the same optional `timelineOrder`, with timestamp and ID fallback for older desktop peers
and standalone-local rows. The current Room schema version lives in `NexyDatabase.kt`.

The active-turn registry retains lossless sequence-ordered replay. Each turn keeps a tail of
at most 2,048 events or roughly 1 MiB of serialized event data before spilling a batch to private
JSONL files under the profile's `cache/active-turns` directory. Spilled tool/text projections
are reconstructed on snapshot requests, avoiding duplicate long-lived payloads in the registry.
A snapshot clones only the in-memory tail; disk events are parsed into request-owned objects.
A single event can exceed the batch threshold. If cache writes fail, replay stays in memory
and the failure is logged. Snapshot requests still materialize the complete replay temporarily.
Files are removed on turn clearing, terminal expiry after 30 seconds, normal shutdown, and
next startup after a crash. These files are a cache, not restart recovery for provider execution.
The synthetic long-turn test exercises over 8 MiB of tool results and exact replay restoration.
On entry or reconnect, clients restore that replay through the same reducer used for
live events. Duplicate sequences are ignored, while original text-segment, thinking,
tool, activity, model, cost, and terminal chronology is preserved.

Desktop history and active-turn requests are scoped to a conversation load generation,
so a late response from a previous conversation cannot replace the current timeline.
Recently rendered messages and view state are cached by conversation. Re-entry restores
the previous scroll position, follow-bottom state, and unread-below state; first-time
entries follow the bottom.

Theme-aware source and behavior tests enforce these rules. Do not infer a blanket ban on
all app motion from the timeline's immediate text rendering policy.
