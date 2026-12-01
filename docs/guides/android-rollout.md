---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/standalone-sync.ts
  - android/app/src/main/java/io/nexy/android/data
---

# Android standalone rollout and recovery policy

## Privacy and telemetry defaults

External telemetry is disabled by default and the standalone implementation sends no analytics
events to Nexy or another telemetry service. Provider requests go only to the endpoint explicitly
configured for that provider. Peer synchronization goes only to the authenticated paired desktop.

Locally retained operational fields are:

| Field | Purpose | Retention/export |
| --- | --- | --- |
| Pending operation count, type, attempts, next retry, last error | Synchronization recovery | Until acknowledged/discarded; error visible in Connection |
| Conflict count, entity/type/field, both canonical values | Lossless conflict resolution | Until resolved; included in encrypted backup |
| Last successful synchronization time | Freshness display | Replaced by next success |
| Attachment transfer state, size, hash, local path | Resumable verified transfer | Until local record deletion; path never synchronized |
| Bounded diagnostic tag/message/time | User troubleshooting | Last 500 in memory; user-exported only |
| Provider/model/token usage/finish reason | Per-message usage and recovery | Stored with the local message |

Diagnostic messages are recursively redacted for authorization headers, API-key/token/secret-shaped
values, data URLs, and base64 payloads, and are truncated to 2,000 characters. Message bodies,
provider credentials, pairing secrets, attachment bytes, and desktop filesystem paths are not
analytics fields. Enabling any future external telemetry requires a separate opt-in UI, published
schema, retention period, deletion mechanism, and security review.

## Staged release gates

The release owner advances cohorts after recording backup, migration, convergence, and
credential-exclusion results:

1. Internal local-cache/offline-draft validation.
2. Direct provider chat acceptance with Android-local credentials.
3. Peer-sync acceptance after an encrypted backup, including conflict and replay scenarios.
4. Limited beta with protocol/schema compatibility and upgrade/rollback checks.
5. Wider release after the [standalone validation plan](../../roadmap/roadmap-in-progress/ANDROID_STANDALONE_ROADMAP.md)
   has device evidence for the supported matrix.

Use release distribution and cohort records to control expansion. The current implementation
has no `standalone_*` rollout-flag controller or automatic cohort rollback. The app's
Standalone/Remote preference controls connection/execution mode. A release rollback must keep
local records readable and exportable and preserve pending operations.

## Stop-release criteria

The release owner stops expansion and prepares a corrective or rollback release when any of these occur:

- Confirmed silent record loss, cross-dataset synchronization, or non-converging replay.
- A credential, pairing secret, raw authorization header, or excluded local path crosses sync or
  appears in exported diagnostics.
- Migration failure prevents read-only access or verified backup export.
- Backup restore passes authentication but fails attachment hashes or relational integrity.
- Conflict resolution discards either version before acknowledgement.
- More than 1% of beta devices experience an unrecoverable migration/database error, or more than
  5% fail three consecutive synchronization attempts for a release-caused reason.

The rollback procedure preserves the database, outbox, conflicts, and encrypted backups. It may disable execution
and synchronization, but must not downgrade the schema destructively or delete pending operations.

## Release checklist

- Create and restore an encrypted pre-migration backup; verify attachment hashes and relationships.
- Test the oldest supported Android/desktop pair, current/current, and one-version overlap.
- Run desktop lint, typecheck, complete tests, production build, and package smoke test.
- Run Android lint, unit tests, debug/release assembly, migration tests, and connected instrumentation
  on the supported emulator/device matrix.
- Run airplane-mode, interrupted-stream, dropped-ack, duplicate/reordered batch, attachment resume,
  conflict resolution, disk-full, corrupted payload, and process-termination scenarios.
- Confirm protocol/schema negotiation rejects incompatible peers without database mutation.
- Confirm API keys, pairing secrets, data URLs, paths, and message bodies are absent from protocol
  diagnostics and telemetry.
- Verify pending age, retry/error, conflict, last-sync, and attachment progress surfaces.
- Record the release cohort, build versions, validation window, observed failures, and rollback owner.
- Publish offline limits, desktop-required features, backup instructions, conflict behavior, known
  issues, and support/recovery steps.
