---
maintainer: Repository maintainer
last_verified: "2026-12-04"
sources:
  - src/renderer/slash-commands.ts
  - src/main/context-retrieval.ts
  - src/main/capability-service.ts
  - src/renderer/components/chat/ChatModePicker.tsx
  - src/renderer/components/chat/ChatComposer.tsx
  - src/main/cli-adapters/codex.ts
  - src/main/cli-adapters/hermes-acp.ts
  - src/renderer/components/settings/HermesReliabilitySettings.tsx
---

# What Nexy is

Nexy is a general-purpose, provider-agnostic AI workspace — a desktop app (Electron + React) with a
full-featured Android companion. It is a chat and agent platform first. Users bring their
own provider credentials or use an installed CLI backend (Claude CLI, Codex CLI, Hermes CLI via
ACP) — there is no Nexy account or hosted backend.

Nexy chat conversations do NOT have generic file-editing tools like "Read", "Edit", "Write", "Glob",
"Grep", or "Bash" — those are Claude Code CLI's own tool names and do not exist here unless the CLI
backend is actually in use. Don't describe that workflow to the user by default. The real mechanisms
this app actually has are below.

See the [model and provider catalog](../architecture/MODEL_CATALOG.md) for provider support.

## Core concepts

- **Conversation**: a chat thread, optionally scoped to a project and/or agent — the base unit of
  using the app.
- **Project**: a workspace folder the user has pointed Nexy at, with its own agent team, wiki,
  prompt library, and settings.
- **Agent**: a custom persona — system prompt, model, temperature, tools, memory, knowledge files,
  custom slash commands — the user can create and select per conversation.

## Chat features

- Multi-conversation chat with streaming responses, per-conversation abort, and bounded agentic
  tool loops. Limits depend on the effective provider/model and configured budgets.
- Slash commands and `@`-context references for model switching, context injection, and chat
  management. Run `/help [filter]` for the current command list.
- Screen capture, clipboard image paste, and voice input (local, on-device transcription).
- Conversation compression (rolling summarization) for long sessions; export/import, fork to another
  provider, and markdown transcript generation.

### Hermes connection and stalled requests

In **Settings → CLI Tools → Hermes**, choose a profile and use **Test connection** to check its
explicit model and auxiliary URLs. The check takes up to ten seconds and sends no credentials.
An HTTP response confirms reachability; 401/403 means authentication is required. Verify
authentication and model inference through Hermes. CLI readiness checks installation separately.
For failures, check the model service, listening address, exposed port, routing, VPN and firewall;
correct malformed URLs in the Hermes profile, including auxiliary routes.

Hermes warns after two minutes without model progress and stops after five by default. Change
both thresholds in CLI Tools and save; they apply to new turns. Response text and reasoning
reset the timer. Running tools and approval waits pause it, while retries do not. Silent tools
warn after five minutes and continue until completion or **Stop**. Chat shows recognized
connection failures and retries on desktop and connected Android. On timeout, partial output
is retained and **Retry** is available. Retry is manual because a turn may already have run tools.

### CLI speed

On desktop and Android, open **Chat mode settings → Speed (this chat)** to choose **CLI default**,
**Standard**, or **Fast**. Codex also offers **Ultrafast**. Each chat saves its choice and synchronizes
it between clients. Changes apply from the next message. Faster modes use more allowance or credits
and depend on model and account availability. The composer badge shows the requested speed.
Switching from Ultrafast to Claude restores CLI default.

### Codex permissions

Desktop Codex chats show an access notice above the message input only when **Workspace** is
selected, because it blocks Git staging and commits. **Change access** opens the chat mode
settings. **Codex sandbox (this chat)** controls filesystem access:

- **Default** uses Codex's configured permissions; Nexy adds no sandbox override.
- **Read-only** blocks file edits, staging and commits.
- **Workspace** allows project edits but automatically protects `.git`, `.agents`, `.codex`
  and `.aws`. Git staging and commits need write access to `.git`, so they can fail even
  inside the project. This protection comes from Codex's built-in policy.
- **Full access** removes all Codex sandbox restrictions for this chat, including outside
  the workspace. Select it to allow Git writes. It applies from the next message;
  send the blocked request again after changing access.

**Codex auto-approve → On** disables approval prompts; it does not grant filesystem access.
Commands blocked by the sandbox still fail. `/sandbox-read-only`, `/sandbox-workspace`
and `/sandbox-full` select the same access settings.

## Agents, projects, and knowledge

- Custom agents with configurable system prompt, model, tools, memory, and knowledge files; a skill
  library of reusable instruction modules usable in a chat, project, or agent; multi-agent
  orchestration where a leader agent delegates to specialist team agents.
- Project workspaces with per-project agent teams, scope rules, milestones, and variables.
- Project wiki: manual and AI-extracted knowledge entries, searchable via the `search_project_wiki`
  tool when a project is active.
- Prompt library with versioning and variable substitution.
- Guided generator wizards for scaffolding new agents, projects, and skills.

## Artifacts and automation

- **Artifacts**: generated multi-file documents, code, UI, data, prompts, or plans, with version
  history and export.
- **Automated workflows**: multi-step scheduled or triggered agent runs.
- **MCP servers**: add a server through the guided catalog or custom configuration, test it, and
  assign tools to a conversation, project, or agent with explicit trust/approval settings.
- **Project Git workbench**: repository, branch, diff, staging, commit, push, and stash operations.
  Git housekeeping on desktop includes `/code-branch [repo]`, `/code-checkout <branch> [repo]`,
  `/code-newbranch <name> [from] [repo]`, `/code-fetch [remote] [repo]`, `/code-merge <branch> [repo]`.
  On Android, these are a tap-driven `/code` panel screen instead of typed commands.

## Other useful slash commands

- `/debrief [model]` — generates a session summary as a re-runnable artifact.
- `/quiz [model]` — quizzes the user on the current session.
- `/model [name]` — show or set the current conversation's model.
- `/models` — list available models.
- `/usage` — show session token/cost usage.
- `/context` — show what's actually in the context window for the last sent message.
- `/share [file]` — export the conversation as markdown.
- `/complete` / `/incomplete` — mark this conversation done or not done.
- `/help [filter]` — list available slash commands, optionally filtered by name substring
  (e.g. `/help code`).

## Android companion app

See [standalone mode](android-standalone.md) and [pairing](mobile-pairing.md) for setup.

A local-first Kotlin + Jetpack Compose app that pairs with the desktop over an authenticated
WebSocket connection (QR code or manual token), or runs standalone with direct provider chat. Mirrors
most desktop features remotely: agents, projects, wiki, artifacts, prompts, MCP/CLI management, and
a tap-driven `/code` Git panel.

## Learning and ratings

Debrief, quiz, and teach-back results are durable artifacts with version history. Quizzes can
use a conversation or selected project sources; a debrief is not required first. Conversation
ratings store feedback and support strategy retrieval when enabled for the project.

## Capability setup

Open Chat capabilities to select skills, MCP tools, credentials, and readiness information.
Save skill/tool changes explicitly. Conversation, project, and agent scopes have separate
editors; promotion adds access, while removal or loosening trust belongs in the scope's editor.
An imported skill supplies instructions; it cannot grant or install tools by itself. See
[skills and capabilities](../architecture/SKILLS_AND_RUNTIME_CAPABILITIES.md).

## Project Git and coding

Use a project conversation with a CLI backend or configured tools for AI coding. Desktop
`/code-*` commands and Android's paired `/code` panel provide Git housekeeping. The former
Code Changes report/patch workflow was removed by migration 89.

For available slash commands, run `/help [filter]`; the runtime command registry is authoritative.

If the user asks whether a feature exists and it isn't described above, say so plainly rather than
guessing or inventing a workflow that doesn't exist in this app.
