---
maintainer: Repository maintainer
last_verified: "2026-12-02"
sources:
  - src/main/chat-handlers.ts
  - src/main/chat-context-builder.ts
  - src/preload/index.ts
  - src/renderer/store/app-store.ts
---

# Architecture — Nexy

## Overview

Nexy is a cross-platform desktop application built with Electron, React 19, and TypeScript. It follows Electron's standard multi-process model with a hard security boundary between the renderer (UI) and the main process (system access, network, database).

## Conversation continuity

`messages.continuation_json` preserves submitted references, attachment contents and images,
and separately stores tool exchanges for the timeline and export. Later user turns receive
submitted user content and assistant-written answers. Stored tool calls, arguments, results,
reasoning, tool images, operational summaries and context failure diagnostics are excluded.

`conversation-continuity.ts` selects rows before the current user ID. API providers, CLI
adapters, orchestration, provider switches, imports and Android standalone use this policy.
Hermes creates a fresh session between user turns. Active-turn tool execution retains complete
call/result exchanges.

Summary coverage includes a history-policy version, invalidating tool-inclusive summaries.
Codex execution and Plan mode share submission framing and a separate 1,048,576 Unicode
character guard. Reports record characters, UTF-8 bytes and token estimates independently.
Unknown model token limits remain unknown.

Context-size failures persist corrective recovery actions. Bounded model-generated previews
summarize older user/assistant text without changing storage until approval. Approved
summaries apply on retry even when the token window fits; the saved current user message is
reused. Editing and new-chat recovery remain available if generation fails.

```
┌─────────────────────────────────────────────────────────────────┐
│  Renderer process  (sandboxed, no Node access)                  │
│  React 19 + Zustand + Tailwind                                  │
│                         │                                       │
│             window.api  │  (contextBridge)                      │
└─────────────────────────┼───────────────────────────────────────┘
                          │  IPC (ipcRenderer ↔ ipcMain)
┌─────────────────────────┼───────────────────────────────────────┐
│  Preload script  (limited bridge, CJS)                          │
│  Exposes typed window.api surface only                          │
└─────────────────────────┼───────────────────────────────────────┘
                          │
┌─────────────────────────┼───────────────────────────────────────┐
│  Main process  (full Node / Electron access)                    │
│                                                                 │
│  IPC handlers ──► Auth ──► BYOK providers / CLI backends        │
│               ──► Providers (native and OpenAI-compatible APIs) │
│               ──► CLI adapters (Claude / Codex / Hermes)        │
│               ──► Orchestrator (multi-agent delegation)         │
│               ──► Agents / Knowledge / Tools                    │
│               ──► MCP servers (stdio child processes)           │
│               ──► File handlers / Context injection             │
│               ──► Database (better-sqlite3)                     │
│               ──► Auto-updater (electron-updater)               │
└─────────────────────────────────────────────────────────────────┘
```

---

## Process Architecture

### Main process (`src/main/`)

The entry point is `src/main/index.ts`. On startup it:
1. Enforces a single-instance lock and registers the app deep-link protocol.
2. Creates the frameless `BrowserWindow` with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
3. Applies a Content Security Policy (relaxed in dev for Vite HMR).
4. Opens the SQLite database (`getDatabase()`), runs schema init and versioned migrations.
5. Registers all IPC handlers via `registerIpcHandlers()`.
6. Initialises MCP server connections and the auto-updater.

### Preload script (`src/preload/index.ts`)

A minimal CJS bridge. Uses `contextBridge.exposeInMainWorld` to attach `window.api` to the renderer. Every method is a thin `ipcRenderer.invoke` or `ipcRenderer.on` wrapper. This is the **only** path through which the renderer can reach the main process.

### Renderer (`src/renderer/`)

A standard Vite + React 19 SPA loaded by the `BrowserWindow`. It has no direct Node or Electron access — all side effects go through `window.api`.

### CLI skill-management bridge

Provider chats and CLI chats share the skill-capture implementation in
`src/main/skill-service.ts`. The service owns SKILL.md parsing, validation, provenance tags,
and case-insensitive upsert behavior. UI approval remains outside the service so every caller
must explicitly complete the same approval handoff before persistence.

When the current user message clearly asks to save, import, keep, or create a reusable skill,
the CLI dispatch path starts a short-lived loopback MCP bridge from
`src/main/skill-save-mcp-bridge.ts`. The bridge:

- binds only to `127.0.0.1` on an ephemeral port;
- authenticates every request with a per-run random secret;
- exposes only `save_skill` through a stdio worker;
- forwards the request to Nexy's approval UI before calling the shared service;
- ignores CLI full-auto mode for this library write; and
- closes in the CLI dispatch `finally` block.

The worker has no database or filesystem persistence access. Existing configured MCP servers
remain governed by their normal trust policy; the Nexy skill bridge is injected only for the
explicit skill-capture turn and is never stored as a user-configured MCP server.

---

## Source Layout

| Area | Entry points and ownership |
| --- | --- |
| Shell and lifecycle | `src/main/index.ts`, `system-handlers.ts`, `updater.ts` |
| Secure renderer bridge | `src/preload/index.ts`, channel types in `src/shared/types.ts` |
| Chat/runtime | `chat-handlers.ts`, `chat-context-builder.ts`, `chat-provider-dispatch.ts` |
| Backend integration | `providers/`, `provider-registry.ts`, `cli-adapters/`, `cli-detection.ts` |
| Tool access | `tools.ts`, `tool-loop.ts`, `mcp.ts`, `capability-service.ts` |
| Persistence | `database.ts`, `database-migrations.ts`, domain handler/service modules |
| Live turns | `chat-turn-emitter.ts`, `active-chat-turns.ts`, `src/shared/chat-turn-types.ts` |
| Presentation | `src/renderer/components/`, `src/renderer/hooks/`, `src/renderer/store/app-store.ts` |
| Android transport and sync | `ws-server.ts`, `ws-handlers.ts`, `standalone-sync.ts` |
| Android local data | `android/app/src/main/java/io/nexy/android/data/` |

Paths without a prefix in this table are under `src/main/`. Use the source entry points
for current submodule names rather than maintaining a second file inventory.


---

## Data Flow: Chat Message

```
User types + sends
       │
  ChatComposer (renderer)
       │  window.api.sendChatMessage(...)
       ▼
  ipcRenderer.invoke('chat:send-message', conversationId, content, options)
       │
  chat-handlers.ts (main)
       │── loads conversation history from SQLite
       │── resolves agent config + context files
       │── creates ChatTurnEmitter for this turn
       │── calls the selected BYOK provider, CLI adapter, or orchestrator
       │
  ChatTurnEmitter (main)
       │── emits ordered, sequenced ChatTurnEvents (chat:turn-event)
       │── simultaneously emits desktop compatibility events (chat:stream-response,
       │   chat:thinking-delta, chat:activity-global, etc.)
       │── routes to both Electron IPC (desktop renderer) and WebSocket (Android)
       │
  Desktop renderer (useChatLiveTurn + useChatTurnReducer)
       │── chatTurnReducer applies events in order → live ChatTurnState
       │── ChatRenderItem adapter builds ordered list for ChatMessages
       ▼
  ChatMessages.tsx renders live + historical items from ordered render list
```

---

## Chat Event Lifecycle

All chat turns flow through a normalized event sequence emitted by `ChatTurnEmitter` (`src/main/chat-turn-emitter.ts`). Events are monotonically sequenced per turn and carry a `turnId` so late events from previous turns can be discarded.

### Event types (`src/shared/chat-turn-types.ts`)

| Event | When emitted |
|---|---|
| `turn_started` | Immediately when `dispatchChatSend` begins |
| `user_message_committed` | After the user message is persisted to DB |
| `activity_changed` | Each time the activity label changes (thinking, tool, preparing) |
| `thinking_delta` | Each reasoning/thinking block chunk |
| `thinking_done` | When a thinking block is complete |
| `tool_started` | When a provider, MCP, or CLI tool call begins |
| `tool_finished` | When a tool call completes (MCP or CLI) |
| `cost_updated` | When token cost is reported by the provider |
| `model_changed` | When the actual model id is known from the stream |
| `assistant_text_delta` | Each text chunk from the assistant |
| `text_segment_done` | Close one answer segment before subsequent activity |
| `turn_completed` | On `stream_end` (normal completion) |
| `turn_failed` | On provider error |
| `history_snapshot_received` | After history is reloaded from DB |

### Desktop lifecycle

```
ChatTurnEmitter.started()
       ↓
  [activity_changed × N] (thinking → tool → thinking → ...)
  [thinking_delta × N]
  [thinking_done × N]
  [tool_started / tool_finished × N]
  [assistant_text_delta × N]
       ↓
ChatTurnEmitter.streamEnd()   → turn_completed
                              → desktop compatibility: chat:stream-response(null)
                              → mobile compatibility: chat:stream-end
       ↓
persistAssistantMessage()     → DB insert with thinking_blocks
broadcastConversationMessages() → WebSocket push to Android
```

Desktop reducer (`chatTurnReducer`) handles `chat:turn-event` exclusively. Compatibility events (`chat:stream-response`, `chat:activity-global`, etc.) are still emitted for backwards compatibility but the reducer ignores them.

### Android lifecycle

Android `ChatViewModel` consumes normalized turn events through `reduceChatTurn`. Text is
displayed immediately; no typewriter drain runs. See [timeline and replay](chat-timeline.md).

**Re-entry restoration**: when a user navigates away while a turn is active and returns, `ConversationMessages` arrives without an assistant response. `ChatViewModel` restores the in-progress state from `WsRepository.activeChatSnapshots` (activity label, thinking blocks, completed tool calls) so the UI shows the correct awaiting state.

**Active history polling**: after `sendMessage()` starts a turn, a 2.5-second poll fires if no stream events arrive. This guards against dropped WebSocket messages during reconnects.

---

## State Management

The renderer uses a single **Zustand** store (`useAppStore`) composed from eight domain slices with **Immer** for immutable updates:

| Slice | Responsibility |
|---|---|
| `authSlice` | Setup/auth mode, provider key readiness, CLI readiness |
| `conversationSlice` | Conversation metadata, selection and model/mode preferences |
| `projectSlice` | Projects list, active project |
| `agentSlice` | Agents list, active agent, agent panel open/closed |
| `uiSlice` | Theme, sidebar visibility, toasts, modal flags, section panes |
| `backgroundActivitySlice` | Background activity tracking |
| `skillSlice` | Skill library and selection |
| `schedulerSlice` | Scheduled task state |

Message history and navigation caches live in `useChat` and `useChatLiveTurn`.
`chatTurnReducer` owns live event projection; renderer state is a projection of durable main-process
history plus the active-turn registry. See [timeline and replay](chat-timeline.md).

The `hydrate` action in `app-store.ts` loads all persistent state from the main process on startup through the relevant `window.api` settings and domain calls.

---

## Database

**Engine:** `better-sqlite3` (synchronous, single-file SQLite)  
**Location:** `{userData}/data/nexy.db`  
**Settings:** `WAL` journal mode, `foreign_keys = ON`

### Schema

| Table | Purpose |
|---|---|
| `settings` | Key-value app settings (theme, hotkey, zoom, provider keys) |
| `projects` | Projects with color, config JSON |
| `conversations` | Conversations with optional agent, model, project, pinned flag |
| `messages` | Chat messages with role, content, attachments, edit history, context snapshot |
| `agents` | Agent configs (name, icon, system prompt, model, tools, etc.) |
| `agent_knowledge_files` | Agent knowledge files with injection mode |
| `mcp_servers` | MCP server configs (command, args, env, enabled) |
| `agent_mcp_tool_overrides` | Per-agent tool enable/approval overrides |

### Migrations

Schema changes are applied via a **versioned migration runner** in `database-migrations.ts`. The current schema version is tracked with SQLite's `PRAGMA user_version`. Each migration runs exactly once, in order, and is idempotent. The current version is the last entry in `MIGRATIONS`; it is intentionally not duplicated here because migrations are append-only.

---

## IPC Channel Model

All renderer ↔ main communication uses typed request-response or push channels. Main-process request handlers are registered through `safeHandle`, which accepts only a registered application window main frame at its exact loaded URL and converts failures to structured error results; new handlers must not call `ipcMain.handle` directly.

The preload bridge rejects structured transport errors, while preserving domain records that
contain diagnostics. `IpcReturn` describes successful domain values; `IpcWireReturn` also includes
`ApiError`. `IpcArgumentMap` introduces request tuples incrementally, starting with conversation
mode updates. Both IPC and WebSocket mode updates use `conversation-mode.ts`; WebSocket command
dispatch awaits handlers and sends a correlated `error` event for uncaught asynchronous failures.

The full channel surface is typed in `src/shared/types.ts` as the `IpcChannels` union. Handler registration is split into domain modules and aggregated in `ipc-handlers.ts`.

---

## Authentication And Backend Setup

Nexy supports BYOK API providers and local CLI backends. Provider API keys are stored with Electron `safeStorage` where available. CLI backends authenticate through their own tools, such as Claude CLI or Codex CLI, and Nexy detects their availability before routing chats to them.

Context assembly supplies a short Nexy orientation and enabled project source roots each turn.
Detailed app help (`read_nexy_help`) and bounded, paginated directory browsing
(`list_project_directory`, under existing project-read permissions) load on demand through API
inline handlers or the CLI context MCP bridge.

Skill activation (`activate_skill`) and supporting text resources (`read_skill_resource`) use
the same handlers through API dispatch and the CLI context MCP bridge, including Hermes.
These tools resolve only skills available to the chat, project or agent; resource reads require
activation first. CLI skill loading does not depend on the backend's own skill store.

Agent instructions, scratchpad substitutions, memory, tool guidelines and always-injected
knowledge are assembled once in the instruction channel. Explicit input and configured
instructions are retained intact. Low-ranked automatic
wiki entries and past strategies are removed before history compression.

`shared/context-budget.ts` resolves limits against the effective backend/model and matching
metadata, profile configuration or documented defaults. Unknown limits remain unknown: they
cannot trigger the former 32,768-token rejection or automatic history compaction. Moving
Claude CLI aliases have a conservative estimate while the CLI manages capacity. API dispatch,
coordinator setup and tool-loop continuation use the same resolved capacity and reserves.

A server-created `ContextBudgetReport` is stored in each user message's `context_snapshot`,
including when preflight rejects it. The inspector shows input categories, effective model and
backend, limit source/confidence, output reserve, headroom, remaining capacity and automatic
reductions. Draft estimates and native CLI overhead are labeled separately; cumulative turn
usage is never treated as a single request's context size. Known required-input overflow keeps
the saved message and identifies its largest contributors. Provider context errors link back
to the same breakdown.

Estimates include reasoning, tool schemas, arguments and images. Compaction retains complete
exchanges, system instructions and the current task. Reaching the iteration limit switches to
an answer-only instruction; DeepSeek terminal requests retain schemas with `tool_choice: none`
and thinking disabled.

Global chat Max tokens supports Automatic (`max_tokens: "auto"`, also the missing-setting default)
and Manual (saved positive numbers). `output-budget.ts` resolves provider-qualified output and
context limits after thinking-mode selection. DeepSeek Automatic reserves 8K tokens without
thinking, 64K with thinking, or 128K at maximum effort. Unknown models retain an output-token default without an invented context limit.
One `OutputBudgetRecovery` instance owns each chat turn: only a typed `length` failure before any
answer text can increase Automatic's budget, once, up to twice the initial reserve and within
model/context limits. Ordinary rounds and both finalisation transports share that allowance.
Recovery compacts whole exchanges, rechecks cancellation, keeps completed tool results, and
discards the failed response's reasoning and tool batch. Manual limits never increase. Notices
use the existing chat activity/text channels; diagnostics contain budgets and counts, not content.

DeepSeek assistant rows retain per-turn provider messages in `messages.provider_history` for
storage and export. Later turns use assistant-written display text and exclude saved reasoning
and tool exchanges. HTTP response and SSE parsers retain UTF-8 decoder state across network chunks.

---

## Provider Abstraction

`src/main/providers.ts` implements a uniform streaming interface over configured API providers:

The [catalog reference](MODEL_CATALOG.md) owns the provider inventory and discovery/fallback
order. `provider-registry.ts` defines endpoint and credential configuration; provider modules
normalize streaming and tool-call messages. CLI implementations live in `cli-adapters/`.
Active requests are tracked for per-conversation cancellation.

---

## Multi-Agent Orchestration

For provider-backed project chat with `workflowMode: orchestrated`, the **orchestrator**
(`src/main/orchestrator.ts`) takes over. Legacy configuration is normalized at routing:

1. A **leader agent** receives the user message along with a `delegate_to_agent` tool definition.
2. The leader may call `delegate_to_agent` with a `agent_id` and `task` to forward sub-tasks to team specialist agents.
3. Each delegation is capped by `MAX_DELEGATION_DEPTH` (default 5) to prevent infinite loops.
4. Activity steps are streamed back to the renderer as `team-activity` messages shown in `TeamActivityBlock.tsx`.

---

## MCP Integration

Model Context Protocol servers are managed in `src/main/mcp.ts`:

- Server configs are persisted in the `mcp_servers` table.
- Enabled third-party servers connect through the sandbox helper and MCP stdio transport.
  See [process isolation](MCP_SANDBOX.md) for OS boundaries and managed-runtime exceptions.
- Tools are discovered from each connected server, then filtered by chat/project/agent
  capability assignment and approval policy before dispatch.
- Server lifecycle (connect, disconnect, reconnect) is managed at runtime via IPC handlers.

---

## Built-in Tools

`chat-context-builder.ts` constructs request-specific tool definitions and inline handlers.
Project file access, terminal commands, help retrieval, skill resources, wiki operations,
and configured MCP tools depend on the enabled capabilities, scope, and plan/approval mode.
CLI-native tool names belong to their adapter rather than a universal Nexy tool registry.
`tools.ts` owns approval coordination; `ToolApproval.tsx` renders desktop decisions.
See [skills and capabilities](SKILLS_AND_RUNTIME_CAPABILITIES.md) for scope and trust ownership.

---

## Artifacts and automation

[Artifacts, workflows, Git, and builds](automation-artifacts-git.md) owns the durable artifact,
workflow, scheduling, publication, and delivery contracts. Desktop executes and stores these
operations; paired Android supplies authoring, review, and control surfaces.

---

## Build & Toolchain

| Tool | Role |
|---|---|
| `electron-vite` | Unified dev server + build for main, preload, renderer |
| `Vite` (renderer) | React SPA bundling, HMR in dev |
| `TypeScript` | All source — `strict` mode, project references per process |
| `tsconfig.typecheck.json` | Non-composite typecheck config (avoids TS6305 project-ref noise) |
| `Tailwind CSS` | Utility-first styling in renderer |
| `electron-builder` | Cross-platform distributable packaging |
| `Vitest` | Test runner across main, renderer, and shared logic |
| `eslint` + `typescript-eslint` | Linting |
| `electron-builder install-app-deps` | Installs/rebuilds native modules for Electron packaging |

### Native module note

`better-sqlite3` and `node-pty` are native dependencies. `postinstall` runs `electron-builder install-app-deps` after `npm install` so packaging uses Electron-compatible native binaries. The builder is configured with `nativeRebuilder: legacy` because `node-pty` ships Windows prebuilds and the default `@electron/rebuild` path can fall back to a slow or failing node-gyp rebuild on Python 3.12+ systems. If native module errors appear at runtime after manual `npm rebuild` or agent-triggered builds, re-run:

```bash
npm run postinstall
```

---

## Testing

Tests live alongside their modules in `__tests__/` subdirectories:

```
src/main/__tests__/           # Main-process unit tests
src/renderer/__tests__/       # Renderer component + hook tests
src/renderer/__tests__/hooks/ # Chat hook tests
```

The test environment for renderer tests uses `happy-dom`. Main-process tests mock Electron and `better-sqlite3` as needed. Run the full suite with:

```bash
npm test
```

---

## Security Model

- Renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- The preload script is the only allowed bridge; it exposes only explicitly listed methods.
- A restrictive CSP is applied via `webRequest.onHeadersReceived`; external `connect-src` is limited to the known API endpoints.
- Provider API keys are stored via Electron `safeStorage` where available (OS keychain encryption on Windows/macOS).
- External URLs opened from the app are delegated to the OS browser via `shell.openExternal`; `setWindowOpenHandler` returns `{ action: 'deny' }` for all in-app navigation.

## Maintained subsystem references

- [Models and provider discovery](MODEL_CATALOG.md)
- [Skills and capability lifecycle](SKILLS_AND_RUNTIME_CAPABILITIES.md)
- [Hermes ACP ownership, readiness, and usage](hermes-acp.md)
- [Timeline ordering, replay, and presentation](chat-timeline.md)
- [Android ownership and synchronization contract](android-sync-contract.md)
- [Artifacts, workflows, Git, and builds](automation-artifacts-git.md)
- [MCP process isolation](MCP_SANDBOX.md)
- [Security and package boundaries](../SECURITY.md)

## Runtime policy and recovery

`agentic-policy.ts` resolves the effective normal/autonomous policy from agent configuration;
tool and capability services apply enabled/trust/approval rules at dispatch. The UI's mode
selection does not itself execute a tool. Context budgets resolve the effective provider/model,
reserve output space, and trim complete exchanges inside active tool execution. Cancellation
must reach the active provider request or CLI process, and useful partial text remains recoverable.

Durable messages, active-turn execution state, and presentation state have separate owners.
History reloads restore durable data; active snapshots/replay restore an ongoing turn; reducers
ignore stale turn IDs and duplicate sequences. Provider failures, interrupted transport, and
context-limit recovery must preserve the user's submitted request. See the context recovery
paths in `chat-handlers.ts` and the ordering rules in the timeline reference.
