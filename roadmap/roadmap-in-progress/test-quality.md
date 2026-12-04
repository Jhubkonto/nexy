---
maintainer: Repository maintainer
last_verified: "2026-12-04"
sources:
  - scripts/test-quality
  - stryker.config.mjs
  - vitest.config.ts
  - vitest.native.config.ts
  - .github/workflows/documentation.yml
  - tooling/mutation/package.json
  - android/app/build.gradle.kts
  - android/gradle.properties
  - android/gradle/gradle-daemon-jvm.properties
  - src/main/__tests__/managed-node-windows.integration.test.ts
  - src/main/__tests__/managed-playwright-windows.integration.test.ts
  - mcp-sandbox/src/windows_backend.rs
status: In progress
---

# Test quality validation

## Remaining work

Measured against the approved four-stage plan, stages 1–4 are complete locally on branch
`validation/test-quality`:

1. All demonstrated gaps are repaired and verified.
2. `npm test` discovers shared tests, the discovery guard rejects unassigned test files,
   and the workflow defines Android and native jobs with retained reports.
3. Stryker covers provider resilience, token counting and the chat reducer; survivors
   are reviewed, all original audit defects are replayed (13 replays) and reports are produced.
4. Two clean mutation runs are recorded and the reviewed baselines are enforced:
   91.94% retry handling, 100% token counting, 100% chat reducer.

Local evidence: Windows and WSL Linux desktop suites, 425 Android unit tests,
21 native integrations, all defect replays, typecheck, lint, build and documentation checks.

| Open point | Classification | What closes it |
| --- | --- | --- |
| Workflow jobs never executed | Test infrastructure | The new Android, native and mutation jobs in `.github/workflows/documentation.yml` run successfully on the first push to `main`; the workflow runs only on pushes to `main`. Local runs of the same commands already pass. |

A clean WSL Linux checkout of `f97643c4` (Node 24.22.0, `npm ci --ignore-scripts`
and `npm run setup:test-runtime`) passed every step of the Linux desktop job: 2,568 tests
in 263 files, all 13 defect replays against a 136-test baseline, typecheck, lint (five
existing warnings, zero errors), discovery, inventory, build, 21 documentation/tooling
tests and the documentation/help checks. Evidence: `reports/linux/head/`.

Making the mutation job a required check is optional for a single-maintainer repository;
the job already fails when a module score drops.

## Verification evidence

### Execution with dependency access on 2026-12-04

`npm run setup:mutation` resolved the pinned Stryker 10.1.1 tools and Vitest 4.1.4.
`tooling/mutation/package-lock.json` is now present. Setup uses `npm ci`; installation
into a separate empty directory also passed (`reports/mutation-clean-install.log`).
The focused mutation configuration reuses the normal main/renderer environments
with the actual module tests and live-hook wiring tests, avoiding a full-repository
related-import scan on every run.

The first mutation report contains 387 mutations: 292 killed, 61 surviving,
26 uncovered and eight timed out. Unlike Stryker's default score, repository scores
do not credit timeouts: provider resilience 54.55%, token counting 85.94%, reducer
75.65%. Original reports are retained in `reports/mutation/initial-audit/`.
Assertions now cover additional error types and spellings, jitter extrema, default
retry timers, exact HTTP 400 handling, timer cleanup, optional conversation IDs,
structured Gemini content, text segments, question cancellation, foreign turns,
multiple tools and field-preserving updates. Two whole-block deletions that hang
the retry loop are individually documented with Stryker directives; they receive
no assertion-detection credit. A third deletion is detected by bounded fixtures and
is not exempted. The focused unmodified baseline passed 100 tests.

Two subsequent runs with identical execution input hash
`0a11cd85aa0805d5a3fcf007a60ec84424acf0af0bd72239917951662978dc51`
(718 files, Node 24.22.0 on WSL Linux) each produced 372 killed, 13 surviving and
two ignored mutations; no uncovered mutations, timeouts or runner errors remained.
Eight survivors are justified equivalent changes; five accepted debug-log changes
remain in the retry denominator. Enforced scores are 91.93548387096774%, 100% and 100%.
The paired archives are `reports/mutation/runs/2026-12-04T15-47-34-661Z` and
`reports/mutation/runs/2026-12-04T15-52-31-372Z`; `npm run check:mutation` passed.

Mutation acceptance now rejects an input hash or report digest that differs from
the successful run record. Baseline decisions and review-ledger updates are excluded
from the execution-pair hash, along with tests outside the configured mutation
scope, so approving a baseline cannot invalidate its supporting pair. General evidence still includes those files. Provenance now also
includes Kotlin sources/tests, fixture content and Android dependency catalogs.

Android resolved its declared dependencies and completed `:app:testDebugUnitTest`
using JBR 21.0.10, Gradle 9.7.1 and two workers. All 425 tests executed, none skipped,
across 75 reports (`reports/android-summary.json`). Both XML guard tests passed.
The standalone Kotlin regression runner compiles copies of the real security
sources and JUnit tests with the cached, declared compiler/dependencies. All 18
baseline tests passed; accepting an expired session at 60000ms and enabling approval
actions for protected notifications each caused assertion failures. Recipes and
logs are retained under `reports/kotlin-regressions/`; the Android CI job runs them.

All 21 native tests passed: 18 SQLite migrations, both npm AppContainer cases and
the browser close/reopen/crash-recovery case (`reports/native-broker-fixed.log`).
The forbidden-file read and runtime-write probes remained denied and fixture cleanup
succeeded. The earlier helper process-creation/GPU errors disappeared with execution
restrictions removed, without weakening the native policies. A separate application
cleanup race was repaired: concurrent shutdown callers now await one shared result,
transient Windows locks receive bounded asynchronous retries, and permanent cleanup
errors remain observable. Six focused broker tests passed. The SDK clears its process reference before its
first close completes; sharing the transport close promise prevents premature cleanup.
Token-derived ports also collided with Windows excluded port ranges (observed failures
on ports 50212 and 50896). The broker now requests an OS-assigned ephemeral port,
awaits listen completion and propagates bind errors. A queued unauthorized-socket
shutdown rechecks authenticated connections before closing the session. The native
connection timeout now matches the SDK default used in production (60 seconds).

GitHub read-only inspection found the existing
[Validation run](https://github.com/Jhubkonto/nexy/actions/runs/47120309341) failed in
Linux tests and cancelled its Windows matrix sibling. No protection or rulesets
are configured (`reports/test-quality/ci-current.json`). CI now keeps both desktop
matrix jobs running after a sibling failure. A clean Linux installation reproduced
many import failures because `--ignore-scripts` omitted Electron's installer; desktop
and mutation jobs now explicitly install that runtime and compile node-pty on Unix. Host-path assumptions in
Project Peek/source fixtures and simulated Windows npx recognition were repaired.
The separate WSL copy and Windows checkout each passed all 2,577 desktop tests and
13 defect replays. Typecheck, lint (five existing warnings, zero errors), discovery,
documentation/tooling, help freshness and builds passed. No branch was pushed.

### Completion of the file review on 2026-12-04

Reviews were completed in priority order on `validation/test-quality` in local commits
`c3a3e02f` through the final ledger commit. Every inventoried test file has a ledger entry
with entrypoints, independent expectations, repairs, remaining gaps and a current source hash.
A review records what the assertions protect; it does not claim complete protection.

Repairs in this pass:

- Four suites that asserted prepared SQL strings now use migrated SQLite and real temporary
  files: agents, artifacts, knowledge and project membership. Cross-agent knowledge reads and
  writes, conversation unbinding on agent deletion and a single primary per project are now
  verified. Tests that only executed SQL written inside the test were removed.
- Expectations derived from production constants now use literal contract values: the
  20-round tool loop, 16,000-character tool-result truncation, the 1 MiB active-turn replay
  budget and 16 kHz voice WAV encoding.
- Weak checks were replaced with observable outcomes: scheduler timer firing and cancellation,
  termination of timed-out deferred commands, exact git metadata, the Anthropic model-list
  credential and endpoint, remembered denials that ignore a replayed approval, exact chat
  sends and slash-command effects.

Seeded-defect results (restored after each run; the unmodified baseline passed):

| Module | Seeded defects | Detected |
| --- | --- | --- |
| `tool-loop.ts` | Round limit 30; truncation 26,000 | Both (six assertion failures) |
| `scheduler-engine.ts` | No start guard; no `clearTimeout`; firing 1 s early | 3 of 3 |
| `project-handlers.ts` | Primary not cleared; reorder index lost; removal not scoped | 3 of 3 |
| `artifacts.ts` | Project filter bypassed; list order reversed; ownership check removed; delete not announced | 4 of 4 |
| `agents.ts` | Conversations not unbound; seeding not idempotent; repeated full-auto drain; import validation removed | 4 of 4 (the drain defect survived until a case was added) |
| `knowledge.ts` | Agent check bypassed; sort order not incremented | 2 of 2 |
| `tools.ts` | Denial remembered as `always_allow` | Detected |
| `pcm-voice-recorder.ts` | 22.05 kHz sample rate | Detected |
| `preload/index.ts` | Removed `listTools` method reintroduced | Detected by `npm run typecheck` (TS2344) |

Verification on Windows after the final commit: 2,568 desktop tests passed in 263 files
(fewer than 2,579 because mock-only tests were consolidated); all 13 defect replays were
detected against a 136-test baseline; typecheck, lint (five existing warnings, zero
errors), discovery, 21 documentation/tooling tests, documentation and help checks, the
production build and mutation baseline acceptance passed. No production, Android, native
or tooling source changed after `d38d5ae1`, so the earlier Android (425 tests) and native
(21 tests) results still correspond to those inputs; they were not rerun. Linux was not
rerun for this pass.

Still open from this pass:

- Replace the remaining SQL fakes recorded in the ledger, chiefly `chat.test.ts`,
  `ws-handlers.test.ts` and `ws-agent-roundtrip.test.ts`.
- Add the modules repaired here to Stryker in a bounded batch, starting with `knowledge.ts`,
  `agents.ts` and the project membership handlers, then follow the two-run baseline procedure.
- Record module-level decisions for the remaining production modules.
- Obtain device results for the 26 instrumentation suites and hosted CI evidence.

### Wider assertion review on 2026-12-04

The ledger now contains 209 current assertion reviews, with UTF-8 source hashes;
162 test files and most production-module decisions remain pending. A review entry
records the actual production entrypoints, independent expectations and remaining
gaps. It is not a claim that the module has completed mutation testing.

Further repairs require exact FCM endpoint/authentication/recipient/payload, distinct
quiz/badge timestamps with exact ordering, nonempty wiki limits and supersession,
exact wiki recency/truncation, a positive project-pane rendering check and the exact
249/250ms search debounce boundary. The duplicate negation in conversation continuity
was replaced with one explicit negation. A recovery test now independently requires
20 tool executions and 22 requests instead of deriving those expectations from the
production iteration constant. Targeted checks passed.

Provider IPC tests now use actual migrated SQLite instead of a SQL-parsing fake.
That fake silently forced the legacy storage branch, hiding modern vault behavior.
The 37 cases now validate exact encrypted/plain vault payloads, retrieval and removal
of both vault and legacy rows, plus literal OpenAI/Anthropic HTTP credentials and
endpoints. Two additional MCP fixtures exercise actual SQL for server persistence,
removal and agent trust assignment; all 67 MCP tests passed. Android's fixture-schema
test no longer describes a JSON library self-round-trip as application preservation;
its schema/event-order checks and separate production sanitization test remain.
All 425 Android unit tests passed again after that change.

Final Windows and WSL Linux desktop runs each passed 2,579 tests in 263 files.
Both platforms passed all 13 defect replays, typecheck and lint (five existing warnings,
zero errors), discovery, 21 documentation/tooling tests, documentation/help checks
and build. The Windows typecheck, lint, documentation/tooling and mutation acceptance
checks passed; its production build had already passed after the broker repair.
The final Windows replay detected every defect against a 136-test passing baseline.
The normalized validation inputs match across platforms (1,084 files):
`067091041cec4c2ef31f9d68b8245fc296dba4d238c51dce8d355c60496bc9e9`.
Evidence is in `reports/test-quality/environment-reviewed.json` and
`reports/linux/environment-reviewed.json`; desktop logs/JSON use the `reviewed`
suffix. These are local results with working-tree changes, not hosted CI results.

Priority follow-through includes the test-owned Android workflow list, source-string
packaging checks, remaining SQL fakes, production modules without import candidates
and the unreviewed large chat/tool-loop/synchronization suites. These are tracked as
open decisions rather than inferred useful from a passing run. Device instrumentation
has an identified runner (`connectedDebugAndroidTest`) but no device result is claimed.

### Earlier execution before dependency access on 2026-12-04

Used the installed managed Node 24.22.0 rather than the shell's Node 20.16.0. Registry
access still fails with `EACCES` (`reports/mutation-setup-current.log`); an offline attempt
with Node 24 fails with `ENOTCACHED` (`reports/mutation-offline.log`). There is no resolved
tooling lockfile. Installation compatibility, real mutation survivors, paired clean reports,
baseline approval and required-check settings therefore remain unverified.

Mutation reporting now rejects operational failures regardless of accepted fingerprints,
requires reasons for accepted and invalid/ignored mutations, rejects stale acceptances,
and checks that all configured modules produce mutations. The runner deletes stale reports,
archives successful JSON/HTML reports with source/environment metadata, and resets its
consecutive-success counter after a failed attempt or changed inputs. Successful execution
alone does not approve surviving mutations. These guards are covered by tooling tests.

The inventory now includes Python report tests and the two Rust source files containing
embedded tests: 371 test files and 626 production modules, including preload code.
Static import traversal finds 267 modules without import candidates; Kotlin entrypoints and mocked/indirect execution
still need review. The persisted `suite-review.json` records seven actual assertion reviews,
leaving 364 pending. This is a bounded first batch, not completion of the suite review.

Repairs in that batch replace auth's regex SQL fake with migrated SQLite execution, test
credential expiry at its exact boundary and revalidate issued references, independently
assert sandbox deny defaults, combine downgrade and transient retry behavior, and assert
the token-count 1499ms/1500ms boundary, stream cancellation and timer cleanup. Five isolated
fault recipes now exercise those guarantees alongside the original eight audited defects.

Android's installed Gradle 9.7.1 was invoked directly because the wrapper's default cache
is outside the writable workspace. With workspace-local `GRADLE_USER_HOME`, JBR 21.0.10
is selected and configuration reaches Maven resolution, where requests fail with
`Permission denied: getsockopt` (`reports/android-validation.log`). No Android test count
is claimed. The standalone XML validator and its two tests (including nine rejected-input
fixtures) pass locally. CI runs them and retains Gradle/toolchain logs plus XML/HTML.

The helper rebuilt successfully from the current Rust source using cached crates, and
all three Rust unit tests passed. Native SQLite still passes 18 tests. Managed Node's
two cases and Chromium's case reproduce their launch failures. Node errors now preserve
the original Win32 error before cleanup and include executable/cwd paths. An explicit
application-name diagnostic did not resolve the failures and was removed.

Chromium 149.0.7827.3 starts outside the helper in headed mode with its browser sandbox
enabled. The integration control also starts the copied payload with the exact sanitized
environment successfully, before the helper path fails during GPU startup with access
denied (`0xC0000022`). This narrows the failure to the managed helper launch or its interaction
with this execution environment; it does not yet establish a supported-runner root cause.
`reports/native/environment.json` retains versions, hashes and direct-control results;
`reports/native/tests.log` and the JUnit-style JSON retain launch stderr. CI now retains
install, helper build/test and provisioning logs even if tests cannot start.

Cross-platform CI and required-check settings cannot be established from this uncommitted
checkout. No branch was pushed. Workflow jobs now retain the revision, input hash, runtime
and CI run link; final acceptance still requires results for one reviewed revision.

Final local verification passed 2,526 desktop tests in 263 files, all 13 isolated defect
replays against a 95-test passing baseline, all 19 documentation/tooling tests, both Python
report-validator tests, discovery, typecheck, lint (zero errors; five warnings), the desktop
build, documentation checks and help freshness. The final native run remains 18 passed,
three failed, zero skipped. Rust's three unit tests and the helper rebuild passed.
Reports are retained under `reports/`; the final working tree is based on commit
`f5ba287ae6fa02b9473c368092be5d21f2389d20`, with input hash
`e95353a9ac5842d966e0e5dc40ea2598ed61c84407581b6aeb1fc3360012c3f1`
in `reports/test-quality/environment.json`. Local changes are explicitly marked dirty.

### Planning snapshot before execution on 2026-12-04

Rechecked the runner scripts, empty mutation baseline, CI workflow, Android toolchain
configuration, native fixtures, and Windows helper launch code. The tooling lockfile and
mutation reports are still absent. CI currently installs mutation tools with `npm install`,
counts Android XML totals without subtracting skips, and uploads only native JSON reports.
These were the source findings before the execution follow-through above.

`npm run test:inventory` completed during this planning update: 368 files, comprising
263 Vitest, 3 Node script, 74 Android unit, 26 Android instrumentation, and 2 Windows
native integration files. Its heuristic grouping leaves 149 files as `other behavior`;
those files require manual classification. This inventory does not certify test quality.

For this documentation update, `npm run check:docs`, `npm run check:help`, and
`npm run test:docs` passed, including all 14 documentation/tooling tests. These checks
validate the updated record and existing tooling, rather than closing its pending runs.

### Prior automated results on 2026-12-04

On 2026-12-04 the desktop run passed 2,521 tests across 263 files with four workers.
The eight audited regression mutations each triggered assertion failures against a
72-test unmodified baseline. The IPC catalog contains all 446 declared channels.
The discovery guard rejects an omitted test, and the IPC assertion rejects an added
channel missing from the catalog. The hook timeout fixture verifies termination of
both the hook process and its descendant, with independent cleanup in `finally`.
The final Windows cleanup change also passed all 67 process/deferred-work tests across
six files; its fallback runs asynchronously so cleanup does not block the main thread.

Typecheck, lint (zero errors), desktop build, documentation checks, app-help freshness,
and all 14 documentation/tooling tests passed. Native SQLite passed all 18 migration
tests under Electron; the other three native tests failed as described above. No
Stryker mutation score or approved baseline has been recorded.

Commands, report locations, runner prerequisites, and baseline review are maintained in
the [development guide](../../docs/guides/development.md#test-quality-checks).
