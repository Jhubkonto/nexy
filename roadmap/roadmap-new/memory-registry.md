---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/chat-context-builder.ts
  - src/main/wiki-context.ts
  - src/main/context-compression.ts
  - src/main/rating-retrieval.ts
status: Proposed
---

# Memory registry

## Remaining work

- Design typed, provenance-backed memory records with namespace, lifecycle, conflict handling,
  and explicit cross-project collection grants. Compare the design with the existing wiki
  before choosing a new store or index.
- Specify retrieval ranking, a bounded automatic memory budget, model-driven expansion,
  citations, source freshness, and observable context-inspector output.
- Prototype against growing knowledge collections; test privacy, migration, deletion,
  stale references, and desktop/Android parity before committing to a storage architecture.

## Verification evidence

Source review: `chat-context-builder.ts` assembles agent memory and always-injected knowledge
whenever agent configuration exists, even with an empty system prompt. It reads registered
knowledge files without the old 32,000-character/100-line truncation. Wiki retrieval,
conversation summaries, and optional rated strategies already exist; there is no shared typed
Memory Registry. Reuse those mechanisms when evaluating the proposal. Device parity and
retrieval performance need measurements during the prototype.
