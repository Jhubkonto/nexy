---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/development-mcp.ts
  - src/renderer/components/settings
---

# Nexy development bridge

The development bridge is a temporary, desktop-only MCP connection for people developing Nexy itself. It is not a project capability and never exposes project conversations, wiki entries, artifacts, agents, skills, workflows, schedules, or other operator data.

Open **Settings → Developer → Desktop**. The **Agent-assisted testing** controls appear only when the configured workspace is an accessible Nexy checkout (`package.json` has `"name": "nexy"`). Connect an external agent, copy the generated MCP setup into that agent, and stop access when finished. The token is fresh per connection, loopback-only, and invalidated when stopped, when the workspace changes, or when Nexy exits.

The `nexy-development` server exposes only checkout context; confined file read/search/write; approved shell commands; Git status/diff/log and approved branch/commit operations; build/preflight/history/cancellation; and a disposable loopback Nexy runtime with dynamically available Playwright tools. Every write, command, Git mutation, build, or runtime action is approved in Nexy. Browser tools are available only for the credential-free disposable runtime.

This bridge has no Android or WebSocket control path. Use it from Nexy Desktop only.

## Test the app from an agent

1. Configure an accessible Nexy source checkout in **Settings → Developer → Desktop**.
2. Under **Agent-assisted testing**, choose **Connect external agent** and copy the MCP setup
   into the external client. The server name is `nexy-development`.
3. Build the checkout using the bridge's approved build tools.
4. Call `start_isolated_nexy_instance` through this development bridge. Nexy starts the built
   app with a temporary profile, separate database, and random loopback CDP endpoint.
5. Use the dynamically exposed Playwright browser tools to inspect and exercise that instance.
   Record observed behavior and retain screenshots/logs when useful.
6. Call `stop_isolated_nexy_instance` and stop external-agent access when finished.

One disposable runtime can be active at a time. Rebuild and restart it after source changes.
The child has credentials removed and external services disabled; the parent cleans it up on
exit. Its CDP endpoint is loopback-only. Runtime controls use the development bridge.
Tool history and the agent's report hold the findings; Nexy does not infer a test
result or persist a separate test-run record.
