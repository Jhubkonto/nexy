---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/mcp.ts
  - mcp-sandbox/src
  - scripts/build-mcp-sandbox.mjs
---

# MCP sandbox boundary

Third-party MCP servers are never launched directly by Nexy. The main process creates a short-lived, bearer-authenticated loopback session and launches the bundled `mcp-sandbox` helper through the MCP stdio transport. The helper obtains the target command, arguments, working directory, environment, and profile only from that authenticated session.

The boundary has two independent controls:

- Nexy controls server assignment, tool provenance, approval, blocking, lifecycle, and secret ownership.
- `mcp-sandbox` controls the MCP process's operating-system access and process lifetime.

The default profile blocks network access and child-process creation, gives the configured working directory read/write access, permits only explicit additional filesystem grants, caps memory at 512 MiB, and bounds process count and diagnostics. Legacy configurations are normalized to this profile.

The helper must be present for the current platform and architecture. Missing,
incompatible, modified, or unsupported helpers produce a sandbox-unavailable
failure. Packaged helpers carry a release-generated SHA-256 integrity record;
platform code signing can be enabled by the release pipeline but is not a
user-facing setup prerequisite. Nexy does not launch the configured command
directly as a fallback.

Linux uses `bubblewrap` with a private process/network boundary and explicit bind mounts. macOS uses Seatbelt through `sandbox-exec` with generated file and network rules. Windows uses the integrity-verified bundled helper (optionally signed by the release pipeline) that launches third-party servers in an AppContainer, grants the AppContainer SID only the requested paths for the lifetime of the process, applies the requested network capability, and assigns the process tree to a Job Object with memory/process limits. A missing or unusable backend remains fail-closed; Nexy never silently launches a third-party server unsandboxed.

## Start-up diagnostics

The MCP SDK reports nearly every start-up failure as `MCP error -32000: Connection closed`. The actual cause is on the helper's stderr: the helper's own `mcp-sandbox: …` failure lines, followed by the server's buffered error output, which the helper flushes (bounded by `maxDiagnosticBytes`) as the server exits. Nexy continuously drains that stream into a rolling tail (`McpSandboxHandle.stderrTail`), waits briefly for it to settle after a failed handshake, and passes it to `mcp-launch-diagnostics.ts`, which:

- classifies the failure (sandbox, missing command, filesystem grant, permission, server crash, silent exit, timeout, missing runtime, browser launch) into a plain-language title, explanation, and remediation actions (`retry`, `repair-sandbox`, `download-browser`, `edit-setup`);
- builds the start-up checklist shown in the UI — managed runtime installed → sandbox started → MCP server started → tools listed → (managed Playwright) Chromium opened a page;
- redacts configured environment values and common credential shapes before anything is displayed or logged.

Every failed start (Test connection, Diagnose connection, or a live connect) records the full report in the error log; the UI links to it with **View logs**. "Test connection" for the managed Playwright runtime additionally opens and closes `about:blank`, because the MCP handshake succeeds without ever launching the browser.

## Managed Node for Windows `npx` servers

On Windows, an ordinary configured `npx` MCP server uses Nexy's version-pinned portable Node runtime rather than the host `npx.cmd`. Both `npx` and the conventional Windows spelling `npx.cmd` (including an explicit host path) use this runtime. This avoids granting an AppContainer access to a system-owned Node installation such as `C:\Program Files\nodejs`.

The runtime is downloaded from the official Node.js release archive to Nexy's user-data directory when an `npx` server with network access enabled is first tested or started. Nexy verifies the archive against a SHA-256 value embedded in the application, extracts it in a private staging directory, validates `node.exe` and npm's `npx-cli.js`, and promotes it only after validation. A failed download or verification never falls back to host Node or an unsandboxed launch.

The Node version and archive checksums ship with Nexy, so a future Nexy release can deliberately replace the runtime. Once its replacement has been verified and activated, Nexy removes superseded versioned Node payloads and npm caches from this dedicated directory on a best-effort basis; it does not touch a user-installed Node runtime or a global npm cache.

The resulting server starts as `node.exe … managed-npx.cjs npx-cli.js …`, inside the existing third-party sandbox. Its runtime directory is read-only; Nexy grants a dedicated user-data npm cache and a fresh per-launch temporary directory read/write access. Network access and child-process creation are still controlled by the server's normal sandbox profile: `npx` cannot download a package unless network access is enabled, and a server that needs children still needs child-process access enabled.

The per-session launcher adapts the pinned npm Arborist path resolver to use Node's native Windows `realpath`. Arborist's JavaScript resolver otherwise opens each ancestor (including protected `C:\Users`) while inspecting the granted npm cache. Native resolution follows symlinks/junctions through Windows without requiring grants to those ancestors. The adapter changes only npm's internal resolver, leaves the verified runtime files untouched, and fails if the expected resolver is unavailable. Node's preserve-symlink flags also travel through `NODE_OPTIONS` to npm's child processes.

For `mcp-remote`, Nexy supplies a private, persistent `MCP_REMOTE_CONFIG_DIR` under `managed-mcp-node/remote-state-<configuration hash>` unless one was explicitly configured. Only that directory is granted read/write; the user's `.mcp-auth` directory remains unshared. A configuration or credential change selects a separate state directory. Paired outer shell quotes around `--header` arguments are removed when launching this bridge, because argument-array editors do not interpret shell quoting.

The opt-in native regression suite copies an installed managed runtime into a temporary test workspace and exercises npm package installation, MCP initialization, tool listing/calls, default and explicit working directories, private-file denial, read-only runtime enforcement, and session cleanup through the real Windows helper:

```powershell
$env:NEXY_TEST_MANAGED_NODE_RUNTIME = "$env:APPDATA\nexy\managed-mcp-node\node-v24.22.0-win-x64"
node node_modules/vitest/vitest.mjs run src/main/__tests__/managed-node-windows.integration.test.ts
```

The launch checklist reports **Managed Node runtime ready** before the sandbox stage. A checksum, download, extraction, or activation failure is reported separately from a sandbox, authentication, or remote-server failure.

## Managed Playwright on Windows

`@playwright/mcp` must create Windows IPC objects when it launches Chromium. AppContainer blocks that operation, causing Node/libuv to retry indefinitely on `ERROR_ACCESS_DENIED`. Nexy's bundled Playwright server therefore has a deliberately narrow Windows-only exception: the helper starts that fixed, application-owned runtime outside AppContainer.

The exception is not available to configured third-party MCP servers. The main process removes `managedRuntime` from every ordinary configuration; only `createManagedPlaywrightLaunch()` can create the `managedRuntime: "playwright"` descriptor accepted by the helper. It still uses the secret-free MCP environment, the helper-owned diagnostic pipe, and a non-breakaway Job Object with kill-on-close, a 1 GiB aggregate memory limit, and a 16-process limit. Chromium is launched with its own browser sandbox enabled; the managed command never supplies `--no-sandbox`.

The managed descriptor retains the read-only runtime paths and isolated writable session directory for consistent launch metadata and for non-Windows backends, although Windows does not apply temporary AppContainer ACL grants to this application-owned runtime.

Before launching its own browser on Windows, Nexy grants `ALL APPLICATION
PACKAGES` and `ALL RESTRICTED APPLICATION PACKAGES` read/execute access to the
managed Chromium payload. Existing ACLs are preserved, and no project or profile
directory receives these grants. Chromium's GPU and renderer sandboxes need to
read their executable and data files; per-user downloads do not inherit the
package permissions normally supplied by a browser installer. This preparation
also repairs existing downloads and fails explicitly if the permissions cannot
be applied. CDP attachment does not modify the downloaded browser's ACLs. See
[Chromium's LPAC filesystem requirements](https://chromium.googlesource.com/chromium/src/+/main/docs/design/sandbox.md#lpac-file-system-permissions).

Browser launch uses a unique profile under the private session directory, with
`--sandbox` explicit. The bundled MCP version caches a shared browser with
`--isolated`; if that browser dies during context initialization, subsequent
calls can keep reusing it even after `browser_close`. A private session profile
avoids this cache and allows a later call to launch a fresh browser. Profile data
lasts only for that helper session and is deleted on teardown. Playwright's
server registry and Chromium's temporary directories also live under that
session, rather than the user's global Playwright registry or temporary root.

The opt-in Windows browser regression test copies an installed managed Chromium
into a temporary test workspace, then exercises navigation, browser close/reopen,
unexpected browser closure, and cleanup through Electron-as-Node and the real
helper, with Chromium sandboxing enabled:

```powershell
$env:NEXY_TEST_MANAGED_PLAYWRIGHT_RUNTIME = "$env:APPDATA\nexy\managed-playwright\chromium-<bundled version>"
node node_modules/vitest/vitest.mjs run src/main/__tests__/managed-playwright-windows.integration.test.ts
```

Validation on 2026-10-26: launch/configuration tests pass. The native browser
regression remains awaiting validation in a normal desktop session: the
restricted execution environment reports GPU subprocess `STATUS_ACCESS_DENIED`
(`0xC0000022`) with and without Nexy's helper. Disabling Chromium's sandbox was
used only as a diagnostic control; production launch retains the sandbox.

Application-owned bridges such as Desktop Navigator, the development bridge, and user-input remain internal Nexy components and are not third-party MCP processes.

## Runtime status and operator workflow

Every MCP server is projected through one runtime-status record for the initial
server list, live desktop updates, and companion metadata. The card badge and
Technical details deliberately use that same record, so a status is never
silently upgraded to a green sandbox check.

- **Nexy-managed** means an in-process Nexy bridge (for example Desktop Navigator). A third-party MCP sandbox is not applicable, and sandbox repair or diagnosis is not offered for it.
- **Sandboxed** means an external server completed its isolated helper launch. This is the only state with the green sandbox check.
- **Sandbox starting** and **Sandbox stopped** are neutral lifecycle states. A stopped server has no running external process; enable it or retry the connection as appropriate.
- **Sandbox unavailable** and **Sandbox failed** require attention. Use **Diagnose sandbox** to run the redacted launch checklist, apply any offered remediation, and open **View logs** for the recorded report.
- **Sandbox status unknown** is a defensive compatibility state for absent or malformed legacy data. It never claims that the process is protected; diagnose it before relying on the connection.

For an external failure, operators should first wait for a starting launch to
settle, enable or retry stopped/offline servers, then run the diagnosis. The
diagnosis identifies the failing runtime, sandbox, server, tools, or browser
stage and can offer repair, setup, or managed-browser actions. Environment
secrets remain redacted throughout this flow.
