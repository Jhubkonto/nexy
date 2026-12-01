---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/shared/types.ts
  - src/main/ws-handlers.ts
  - android/app/src/main/java/io/nexy/android/data
status: Deferred
---

# WebSocket protocol generation

## Remaining work

- Inventory duplicated desktop event/command types, Android models/parsers, and reducer
  fixtures. Choose a schema representation and migration strategy before generating code.
- Generate one event family and compatibility fixtures first; prove unknown-field/version
  handling and identical request/error semantics on both clients.
- Expand only after generated output is deterministic and CI detects drift. Decompose
  connection/sync repository ownership separately from the wire-format migration.

## Verification evidence

Desktop shared types, WebSocket handlers, Android models, and event parsing remain distinct
sources. Existing sync version negotiation and compatibility behavior must survive migration.
The old proposal's line/variant counts are obsolete and are not an implementation estimate.
No protocol generation is introduced by this cleanup.
