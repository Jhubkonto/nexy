---
maintainer: Repository maintainer
last_verified: "2026-12-04"
sources:
  - package.json
  - scripts/package-electron.mjs
  - scripts/build-mcp-sandbox.mjs
  - src/main/mcp-sandbox.ts
  - android/app/build.gradle.kts
  - vitest.config.ts
  - stryker.config.mjs
  - scripts/test-quality
  - .github/workflows/documentation.yml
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

CI runs documentation checks plus TypeScript checks, lint, discovery, regression replay,
Vitest suites, and desktop builds on Windows and Linux. Separate jobs run Android unit
tests, Windows native integration tests, and mutation analysis. Results are uploaded even
when a test job fails; skipped-test reasons appear in the Vitest JSON report.
Device checks stay open until someone records a device result. For agent-driven UI checks,
use the [development bridge](development-mcp.md).

## Test quality checks

`npm test` includes main, renderer, and shared projects and defaults to four workers.
After installing dependencies with `--ignore-scripts`, run `npm run setup:test-runtime`
to install Electron and compile node-pty on Unix before testing. Unix compilation requires
Python and a C++ build toolchain. Electron's logging dependency resolves its runtime even
when Electron's API is mocked. CI performs this step explicitly.
The main project uses the sql.js SQLite shim. `npm run check:test-discovery` compares
tracked and new test files against Vitest's discovered files and explicit Node/Android/native
runner assignments. A new test in an undiscovered directory fails this check.

`npm run test:regressions` verifies an unmodified baseline, then replays the eight audited
defects separately: duplicate chat events, excessive retries, zero retry delay, wrong
Anthropic credentials, disabled OpenAI token counting, Git whitespace parsing, untrusted
renderer URLs, and out-of-order thinking completion. Five further probes cover credential
expiry, sandbox deny defaults, logout token deletion, and token timeout/cancellation.
It changes code only during test
loading. Each replacement must match once, execute, and cause an assertion failure.
Setup errors, empty runs, and timeouts fail the check. Reports are in `reports/regressions/`.

`npm run test:inventory` writes `reports/test-quality/inventory.json`, listing test files,
direct production imports, transitive import candidates, declared behavior labels,
production modules without import candidates, and mutation review state. Kotlin entrypoints
still require manual mapping. The [suite review ledger](../../scripts/test-quality/suite-review.json)
records actual assertion reviews and unresolved gaps; unreviewed files remain pending. Review
hashes identify stale decisions after a test changes; mapped Kotlin entrypoints also
participate in the production inventory. Type-only modules are recorded separately.
Review
modules in this order: credentials and authorization, persistence, process lifecycle,
synchronization, then UI behavior. Read the assertions and follow indirect imports when
reviewing each module; the inventory extracts labels rather than certifying their quality.

### Mutation analysis

Use Node 22+ and install the isolated test tools once:

```bash
npm run setup:mutation
npm run test:mutation
```

The pinned [Stryker Vitest runner](https://stryker-mutator.io/docs/stryker-js/vitest-runner/)
installs reproducibly from `tooling/mutation/package-lock.json` using `npm ci`. It
reuses the existing Vitest environments and mocks with two mutation workers and a
bounded test selection in `vitest.mutation.config.ts`. The initial
modules are provider resilience, token counting, and the chat reducer. JSON, HTML, and
per-module summaries are written to `reports/mutation/`. Counts distinguish killed,
surviving, uncovered, timed-out, invalid, and runtime-error mutations. The assertion
detection score credits only killed mutations; timeouts never count as detection.

CI publishes reports on pull requests and runs weekly and on manual invocation. The
[baseline](../../scripts/test-quality/mutation-baseline.json) enforces the three initially
reviewed modules after two matching successful runs: retry handling at 91.94%, token
counting and the chat reducer at 100% after reviewed equivalent mutations. For each module, review every survivor and uncovered branch, strengthen missing
assertions, and rerun. Document an equivalent mutation with its report fingerprint and a
specific reason in `equivalentMutations`; stale exemptions fail validation.
Accepted survivors and invalid/ignored mutations also require fingerprints and specific
reasons. Timeouts, runtime errors and pending results fail validation even if accepted in
the baseline. Every configured module must produce mutations.

After two consecutive clean runs, review the candidate in
`reports/mutation/baseline-candidate.json`. Copy the reviewed module record into the
baseline, record the observed `cleanRuns`, set `reviewed` and `enforce` to `true`, and
include the two CI report links in the pull request. `npm run check:mutation` rejects score
decreases, missing enforced modules, and new unresolved mutations. Baseline changes stay
visible in the pull request. Add production modules to `stryker.config.mjs` as their review
is completed. Coverage locates missing execution; mutation results assess assertions.
Each successful run archives its JSON/HTML reports, summary and input hash under
`reports/mutation/runs/`. The consecutive-run counter resets on changed inputs or a failed
attempt; it records successful execution, while baseline approval still requires survivor review.
Acceptance also checks the report digest and execution-input hash against the successful
run record. Review decisions and tests outside the configured mutation scope are excluded
from the execution-pair hash, while general validation evidence includes every test.
The scope is defined in `scripts/test-quality/mutation-scope.mjs`. Kotlin, fixtures and Android version catalogs participate in provenance.
`scripts/test-quality/evidence.mjs` records the revision, source hash, working-tree state,
runtime and CI run link. A dirty local result cannot establish validation of a committed revision.

### Native and Android runners

On Windows x64, `npm run test:native` runs the SQLite migration tests with the actual
better-sqlite3 binary under Electron, plus the managed Node AppContainer and managed Chromium
helper integration tests. Run `npm install` and `npm run build:mcp-sandbox` first. Set
`NEXY_TEST_MANAGED_NODE_RUNTIME` to the verified portable Node directory used by Nexy
and `NEXY_TEST_MANAGED_PLAYWRIGHT_RUNTIME` to the matching managed Chromium directory.
CI provisions these from the pinned runtime sources with
`node scripts/test-quality/prepare-native.mjs`. Missing prerequisites or skipped native
tests fail the runner. Native results are in `reports/native/tests.json`; environment,
binary hashes, launch controls and stderr logs are retained alongside it. The browser
fixture compares the copied payload and sanitized environment outside the helper before
testing the helper. CI retains install/build/provisioning logs even when setup fails and
runs the Rust unit tests with `cargo test --manifest-path mcp-sandbox/Cargo.toml`.

Android unit tests run `:app:testDebugUnitTest` with JBR 21 and the SDK declared in the
app module. `python scripts/test-quality/android-results.test.py` tests the report guard;
`python scripts/test-quality/android-results.py` validates Gradle's JUnit XML. CI requires
actual executed tests, zero failures/errors, and consistent testcase totals. It rejects
empty, skipped-only and malformed results, and uploads XML/HTML plus toolchain/setup logs.
Dependency resolution failures fail the job. Instrumentation tests run separately with
`connectedDebugAndroidTest` on a device or emulator.

After Gradle has resolved dependencies, `npm run test:kotlin-regressions` replays two
isolated security defects against the actual pure Kotlin sources and JUnit tests.
Set `JAVA_HOME` to JBR 21 and, for a custom Gradle cache, set `GRADLE_USER_HOME`.
It requires an 18-test passing baseline and assertion failures for the exact app-lock
expiry boundary and protected notification approval policy. It compiles copies under
`reports/kotlin-regressions/`; compiler failures and runner errors fail validation.
