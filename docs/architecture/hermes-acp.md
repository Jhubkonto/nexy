---
maintainer: Repository maintainer
last_verified: "2026-12-03"
sources:
  - src/main/cli-adapters/hermes-acp.ts
  - src/main/cli-adapters/registry.ts
  - src/main/cli-detection.ts
  - src/main/cli-adapters/hermes-watchdog.ts
  - src/main/cli-adapters/hermes-status.ts
  - src/main/hermes-endpoint-diagnostics.ts
  - src/renderer/components/settings/HermesReliabilitySettings.tsx
---

# Hermes ACP usage contract

Nexy treats ACP `session/update` messages with `sessionUpdate: "usage_update"` as authoritative
only when they include explicit numeric `inputTokens`/`outputTokens` fields (snake_case aliases
are accepted for wire compatibility). The optional USD cost is read from `cost.amount` when
`cost.currency` is `USD`.

The legacy `used` field is intentionally ignored because ACP does not define it as input tokens;
it may represent a context budget or another provider-specific total. Until Hermes emits the
explicit fields, Nexy displays its local estimate before sending and does not fabricate a
provider-reported usage total afterward.

## Runtime and configuration boundary

Nexy launches a fresh `hermes acp` session for each user turn. The request includes
permitted user/assistant text and submitted images. Tool exchanges remain available during
that turn, then stay in durable timeline storage without entering the next turn's prompt.
Session settings and approval routing remain bound to the selected profile and model.

Hermes remains the owner of authentication, provider credentials, profile configuration, memory,
skills, hooks, and its internal state. Nexy never imports or displays those credentials. The
operator changes them in a terminal with Hermes commands such as `hermes setup` or `hermes auth`,
then uses Nexy's Recheck action. Nexy owns the project cwd, additional directories, approved MCP
servers, permission decisions, conversation transcript, and normalized desktop/Android events.

Profile discovery follows Hermes's active home exactly. Nexy first uses the optional Hermes home
override saved in **Settings → CLI Tools**, then `HERMES_HOME` when present, otherwise the platform
default (`%LOCALAPPDATA%\\hermes` on Windows and `~/.hermes` on POSIX). The selected root must
contain `<home>/profiles`; Nexy scans only that directory. It shows the synthetic `default` profile
plus named directories that have a valid Hermes profile name and at least one Hermes
identity/configuration marker (`config.yaml`, `profile.yaml`, `.env`, `SOUL.md`, or `auth.json`).
Tombstoned, invalid, markerless, and non-directory entries are ignored and reported in discovery
diagnostics. Nexy does not copy or link profiles automatically. If profiles live in another
repository, choose that repository root in **Settings → CLI Tools**, or point `HERMES_HOME` at it
before launching Nexy, or create an operator-managed junction or symlink; never copy the
credential-bearing files into the Nexy project. The setting stores only the path, and Nexy never
reads or edits Hermes credentials.

Nexy routes to Hermes only after the asynchronous `hermes acp --check` readiness probe succeeds.
The probe distinguishes installation failures and classifies authentication/configuration errors
if the CLI reports them. The installed Hermes check verifies dependencies/imports; its success
does not prove provider authentication, endpoint connectivity, or inference. An installed binary
alone is not sufficient for selection.

## Connection diagnostics and inactivity

**Settings → CLI Tools → Hermes → Test connection** checks the explicitly configured
`model.base_url` and auxiliary `base_url` routes in the selected profile's `config.yaml`, using
the same root/profile resolution as chat. A missing/deleted or invalid profile is rejected;
the check never falls back to another profile. GET requests append `/models` to each base URL.
Matching URLs share one probe. The check has a ten-second network budget and probes at most
16 distinct URLs. It does not follow redirects, open credential stores, send credentials, or
relay response bodies/raw errors. URLs containing credentials, query strings, fragments, or
unsupported schemes are rejected. Missing explicit URLs are reported as not configured for
this diagnostic; provider-managed and environment-based endpoints need checking through Hermes.
HTTP 401/403 means reachable with authentication required; other HTTP responses prove only
reachability, including redirects and error responses. None proves successful inference.

The turn-owned watchdog starts with `session/prompt`. Defaults warn after 120 seconds without
model progress and cancel after 300. Non-whitespace response text or reasoning resets the timer;
usage, retries and unrelated ACP traffic do not. Executing tools are tracked by call ID,
including parallel calls. An explicit `pending` tool does not suspend model waiting. Installed
Hermes emits status-less `tool_call` from its execution-start callback, so omitted/null status
is treated as running for compatibility. `in_progress` updates also start execution tracking.
Model waiting resumes with a fresh timer after the last executing tool and approval finish.
Each running tool warns once after five minutes without changed text content; new tool progress
rearms that warning. Tools are not automatically stopped. Existing Hermes/tool limits still apply.

The global `hermes_inactivity` setting stores `{ warningSeconds, cancelSeconds }` as one JSON
value in existing settings storage. Desktop IPC and companion writes validate whole seconds
with `0 < warningSeconds < cancelSeconds <= 86400`. Missing/invalid stored values use defaults.
Settings apply only to subsequent turns. Startup retains its separate 60-second initialization
and five-minute session-creation deadlines; Stop also interrupts startup.

On inactivity expiry Nexy emits status, sends `session/cancel`, and allows one second for a
cooperative response. Otherwise it closes the connection and escalates process-tree termination
through the transport's 500 ms shutdown window. Timeout remains a timeout even if Hermes returns
success during cancellation. Late progress/approval results cannot revive the turn. All terminal
paths clear watchdog/cancellation timers, close unfinished timeline blocks/tools, and preserve
partial output and completed results. The chat error is typed `timeout` and permits user-initiated
Retry; Nexy never replays the turn automatically.

Startup, session creation, model waiting, recognized connection failures, recovery cycles and
backoff appear through the existing `activity` → `activity_changed` path on desktop, Android and
active-turn reconnect snapshots. The stdio transport decodes fragmented UTF-8 stderr and bounds
lines to 8,192 characters; the adapter strips escape sequences and emits only fixed labels with
bounded numeric counts/delays. Duplicate consecutive diagnostics are suppressed. Raw stderr
is never copied into chat timeout/exit messages or the adapter's durable lifecycle log.
Meaningful model progress clears retry status. Unknown diagnostic lines are ignored, so
visibility depends on Hermes's known logging formats; the watchdog does not depend on them.
Recognizable legacy retry wait notices received as thought chunks are also normalized to
activity and cannot extend the model deadline or enter persisted reasoning.

For an unavailable local endpoint, verify the host/service, listening interface, exposed port,
Windows routing, VPN and firewall before changing the profile. Use a stable Windows-accessible
address when a virtual network address changes. Correct the main and auxiliary routes together,
including malformed schemes, using Hermes-owned configuration. Verify model discovery and a
minimal inference request through Hermes, then a Nexy chat; the unauthenticated connection test
alone is not an inference smoke test.

Both chat model pickers (desktop and connected Android) show one group per discovered Hermes
profile instead of a separate profile control. Each group's source key is `hermes-cli:<profile>`
(`default` first, then alphabetically) and its label is `Hermes · Default` or
`Hermes · <profile>`, with the profile's configured model and description as muted subtext.
On desktop the profile groups collapse into a single **Hermes** row: it opens a profile menu, and
each profile opens its own model menu.
Model IDs inside a group stay bare; the profile is never encoded into the model ID, because
`getProviderForAgent()` splits on the first `:` and would read the remainder as an OpenRouter ID.
Choosing a model writes the model, `cli_backend = 'hermes-cli'` and
`conversations.conversation_hermes_profile` together in one call; choosing from the Default group
stores no override. A selection made in a brand-new draft chat is held locally and sent with the
first message, because the conversation row does not exist until then. Searching the picker by
profile name narrows it to that profile's group. Profile groups are opt-in
(`model:list-available` option `hermesProfileGroups`, WS `model:list` flag `hermesProfileGroups`);
generators, settings and older Android clients keep the single `hermes-cli` group.

The effective profile for a turn is resolved as follows: an agent whose backend is Hermes pins its
own profile (its picker shows only that profile's group), then the conversation's override, then
the project or global default, then `default`. A profile carries its own memory, skills and
`SOUL.md`, so switching profile mid-conversation respawns the Hermes session (the session
fingerprint includes the profile). If a selected profile is later deleted, the adapter warns and
falls back to `default`.

Permission requests are fail-closed: Nexy's ordinary approval resolves to Hermes's `allow_once`
option, while deny, timeout, cancellation, stale UI, and disconnected clients select Hermes's
deny option when available. Full-auto approval is an explicit trusted-agent policy and does not
broaden the session's filesystem or MCP boundary.

Session processes are closed on cancellation escalation, emergency stop, idle expiry, and Electron
shutdown. A failed or cancelled turn is never automatically retried through the legacy
`hermes -z` adapter. That adapter exists only behind the development-only
`NEXY_DEV_HERMES_LEGACY=1` flag with `NODE_ENV=development` for rollback diagnostics.

Nexy's context MCP endpoint stays stable across compatible Hermes turns. Each turn refreshes
its read-only help and directory handlers, then deactivates them when the turn ends. Schema or
permission changes invalidate the session; an idle endpoint expires after ten minutes and its
replacement also forces session bootstrap. Context budgeting uses the effective profile/model
configuration before dispatch, with unknown backend overhead labeled in the saved report.
