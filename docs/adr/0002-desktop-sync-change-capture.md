# Desktop synchronization change capture

Date: 2026-12-02

Status: Accepted

## Context

Desktop mutations use SQL in multiple feature owners and transports. Snapshot scanning previously
advanced sync revisions only when a peer requested hydration. An Android push between a desktop
edit and the next scan could therefore overwrite that edit without a conflict. Desktop deletion
also lacked a reliable tombstone path. Moving each existing writer into a new service layer would
require a broad migration before providing a complete correctness boundary.

## Decision

Capture inserts, updates and deletions in SQLite triggers for the seven synchronized entity
families. Commit logical revisions, deletion tombstones and durable dirty markers in the same
transaction as the entity write. The sync service serializes sanitized payloads into version
history and the desktop change journal before conflict evaluation and delta construction.

This supplements [the Android synchronization strategy](0001-android-content-synchronisation-strategy.md).
Room and the Android durable outbox retain their existing ownership. The maintained wire and
failure semantics live in [the sync contract](../architecture/android-sync-contract.md#desktop-mutation-and-conflict-ownership).

## Consequences

Raw SQL, cascades and future writers participate automatically. Revision tracking does not depend
on wall-clock precision or every transport remembering to call a bookkeeping function. Payload
sanitization remains in TypeScript rather than duplicating portable JSON rules in SQL.

Every synchronized-table write incurs trigger work for known datasets. Multiple physical updates
may advance the logical version more than once; versions express order, not an edit count. Dirty
markers coalesce payload serialization, so intermediate states between synchronizations are not
an audit trail. New synchronized families require a migration adding their capture triggers.

Rejected alternatives were scanning immediately before every push, which still misses deletions
and timestamp collisions, and a repository-wide mutation-service conversion, whose migration cost
is disproportionate to establishing this durable boundary. Domain services can still be extracted
incrementally without making sync correctness depend on that refactoring.
