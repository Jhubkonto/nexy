---
maintainer: Repository maintainer
last_verified: "2026-12-02"
sources:
  - package.json
  - scripts/package-electron.mjs
  - scripts/build-mcp-sandbox.mjs
  - src/main/mcp-sandbox.ts
  - android/app/build.gradle.kts
---

# Development and release checks

## Prerequisites

- Node.js 22.13+ in the 22.x line or Node.js 24.x; npm 10+; Git.
- Windows 10/11, macOS 12+, or Linux with Electron's runtime libraries.
- Python and platform C++ build tools when native dependency prebuilds are unavailable:
  Visual Studio Build Tools with Desktop development with C++ on Windows, Xcode Command
  Line Tools on macOS, or the distribution's compiler/build toolchain on Linux.
- MCP sandbox helper builds and packaging: Rust with Cargo and rustup, plus the target
  platform linker/SDK. Windows helper builds need the MSVC C++ toolchain and Windows SDK.
  The packaging script builds and verifies the Rust MCP helper before calling electron-builder.
- Linux MCP execution needs `bubblewrap`; macOS uses `/usr/bin/sandbox-exec`.
- Android builds use Android Studio's bundled JDK, or the JDK selected by the desktop build
  handler. SDK and plugin requirements are declared in [the app module](../../android/app/build.gradle.kts)
  and [the version catalog](../../android/gradle/libs.versions.toml). Set up an emulator or
  attach a device for instrumentation and physical interaction checks.

The minimum Node version follows the installed dependency engine requirements, including
jsdom and better-sqlite3. Recheck them when upgrading dependencies.

## Install and run

From the repository root:

```bash
npm install
npm run build:mcp-sandbox
npm run dev
```

The postinstall command is `electron-builder install-app-deps`; it builds native dependencies
for Electron's ABI. `npm run build:mcp-sandbox` builds and stages the helper for the host
platform and architecture. The helper is required to launch external MCP server processes;
neither `npm install` nor `npm run dev` builds it automatically. Rerun the helper build after
changing its Rust source or switching target platforms or architectures; see the
[helper build guide](../../mcp-sandbox/README.md) for explicit target arguments.

`npm run build` creates main, preload, and renderer bundles in `dist/`.

For `NODE_MODULE_VERSION` errors, stop Nexy and run
`npx electron-builder install-app-deps`, then restart. Rerun this step before launching the
app after manually rebuilding a native module for another Node ABI.

## Packaging

`npm run package` packages the host platform and architecture. Use `package:win`,
`package:mac`, or `package:linux` for a specific platform. Set `NEXY_PACKAGE_ARCHS` to a
comma-separated list such as `x64,arm64` when preparing a multi-architecture release on a
host with the appropriate toolchains. Builds run sequentially per architecture.

Packages are written to `release/`; the unpacked application can run directly. Local
helper packaging uses SHA-256 integrity records. Release signing configuration and
`NEXY_MCP_SANDBOX_REQUIRE_SIGNATURE=1` are described in the
[helper build guide](../../mcp-sandbox/README.md). Review
[security and package boundaries](../SECURITY.md) for Firebase build inputs and secret
exclusion requirements.

## Command inventory

The authoritative command inventory is the `scripts` object in
[package.json](../../package.json). Run `npm run` to print the available commands.

## Validation and release checklist

1. Update affected guides, architecture references, plans, and the
   [app-help source](nexy-help.md) with the behavior change.
2. Run `npm run generate:help` after editing help, then `npm run check:help`,
   `npm run test:docs`, and `npm run check:docs`.
3. Run `npm run typecheck`, relevant Vitest suites, and `npm run build` for runtime
   or generated-help changes. Run `npm run lint` before submitting code changes.
4. For theme changes, run `npm run check:ui-theme` and `npm run check:ui-contrast` and
   follow the [UI baseline](../ui/8bit-baseline/README.md).
5. For Android changes, run `./gradlew lint testDebugUnitTest assembleDebug` from
   `android/` (`.\gradlew.bat` on Windows). Run `connectedDebugAndroidTest` with a
   device, then the manual scenarios in the affected active plan.
6. Before release, run `npm test`, `npm run check:package-boundary`, and
   `npm run security:scan`; build the target packages and verify launch, provider setup,
   Android pairing/offline recovery, and affected user journeys. Record the actual
   command results and device/build details in the change or open plan.

CI runs documentation checks plus TypeScript checks, lint, Vitest suites, and desktop builds on Windows and Linux.
Device checks stay open until someone records a device result. For agent-driven UI checks,
use the [development bridge](development-mcp.md).
