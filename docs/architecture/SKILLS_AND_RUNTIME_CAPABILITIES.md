---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/chat-context-builder.ts
  - src/main/skill-service.ts
  - src/main/capability-service.ts
  - src/main/mcp-registry.ts
  - src/renderer/components
---

# Skills and runtime capabilities

## Lifecycle

A skill supplies instructions and supporting resources; an MCP server supplies executable
tools. Agents and projects provide reusable scope and policy. A conversation can use skills
and tools without selecting an agent.

1. **Discover:** scan enabled source roots such as `.claude/skills`, `.agents/skills`, and
   `skills`. Discovery lists packages without importing or activating them.
2. **Import:** copy the selected package into Nexy's managed skill library. `SKILL.md` is
   the instruction source; manifests and agent metadata describe the package.
3. **Assign:** select a skill or configured MCP server for this chat, project, or agent.
   Assignment and trust determine availability; they do not execute an instruction or tool.
4. **Activate:** invoke a selected skill explicitly, such as `$skill-name`, or let the runtime
   activate an available skill when applicable. Supporting-resource reads require activation.
5. **Execute:** dispatch only tools allowed by the effective scope, trust, and approval rules.
   A skill cannot install, enable, or grant access to an MCP server by itself.

## Setup from chat

Import a package from Skills or an enabled source, then open **Chat capabilities**. Select the
skill and any required configured tool server. Use **This chat** for a one-off setup, or add it
to the project/agent for reuse. Review readiness and save skill/tool changes explicitly.

If readiness reports a missing or disconnected tool server, use **Open MCP setup** or **Fix MCP
setup**, complete configuration and connection testing, then return to the chat. The paired
Android capability sheet routes desktop-owned setup to the same management surfaces. A browser
server connection and a successful browser launch are separate checks; use its launch diagnostics
when browser startup fails.

## Scope editing and trust

### One authoritative editor per scope

Each scope has exactly one surface that owns its full set, and that surface is the only one with
replace semantics:

| Scope | Authoritative editor | Semantics |
| --- | --- | --- |
| This chat | Chat composer capabilities modal | Replace — the submitted selection is the profile |
| This project | **Project Settings → Capabilities** | Replace — removal and trust loosening happen here |
| This agent | Agent panel → Skills/MCP | Replace, backed by the agent attachment and trust tables |

The modal's "Add to project" / "Attach to agent" buttons are **additive shortcuts**, not editors.
They union the selection into the target scope and, through `mergeTrust`, can only ever tighten an
approval level. That asymmetry is deliberate: a chat must not be able to silently loosen a
restriction that a project or agent imposed. The consequence is that a grant can only be *removed*,
and an approval level only *loosened*, from the scope's authoritative editor — so every scope needs
one.

The composer opens **Chat capabilities**, using the shared modal shell with Skills, MCP tools,
Credentials, and Readiness tabs. Scope and save controls remain visible while tab content scrolls.
Skill and MCP edits are saved explicitly and survive status refreshes and tab changes. Closing,
changing scope, or following a management link asks to discard unsaved edits. Saving keeps the
modal open and refreshes readiness, which reflects saved capabilities and their provenance.
Credential Grant and Remove actions apply immediately to the active chat, regardless of scope.


## On-demand skill resources

`activate_skill` and `read_skill_resource` share handlers between provider dispatch and the
CLI context bridge, including Hermes. Only skills available to the chat, project, or agent
can activate; supporting-resource reads require activation first. This path does not depend
on the CLI backend's own skill store. See `context-retrieval.ts` and `chat-context-builder.ts`.

## MCP discovery and setup

The MCP workspace offers catalog-first setup and an advanced/custom-server path. It can search
the live MCP registry through `mcp-registry.ts`, which keeps a persisted bounded cache for
fallback. Registry package/transport metadata is normalized into installable configuration;
unsupported or incomplete entries remain visible without inventing required arguments.
Discovery does not itself install, enable, assign, or trust a server. Connection testing,
required-secret entry, runtime status, and explicit scope/trust decisions complete setup.
