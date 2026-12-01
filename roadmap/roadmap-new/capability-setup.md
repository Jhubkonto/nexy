---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/chat-context-builder.ts
  - src/renderer/components
  - android/app/src/main/java/io/nexy/android/ui
status: Proposed
---

# Capability setup follow-ups

## Remaining work

- Unify advanced package discovery and the existing guided MCP installation with the chat
  capability readiness flow. Explain import, installation, assignment, and activation as
  separate actions and preserve explicit trust decisions.
- Verify management and readiness parity on paired Android, including missing/disconnected
  servers, unsaved edits, registry search results and cached fallback, add-time trust,
  and return navigation after setup. Fix confirmed gaps while preserving provenance
  and explicit approval decisions.

## Verification evidence

Desktop and Android chat capability entry points, chat/project/agent profiles, scope editors,
additive promotion, and on-demand skill activation are implemented. The current lifecycle is
documented in [skills and capabilities](../../docs/architecture/SKILLS_AND_RUNTIME_CAPABILITIES.md).
The old diagnosis that skills require creating an agent is obsolete. MCP catalog-first setup
and live registry search/caching are implemented in `McpServerPanel.tsx` and `mcp-registry.ts`.
Remaining setup integration and device journeys require validation.
