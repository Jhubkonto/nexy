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

The repository maintainer owns closure and evidence review. Each implementation change
must include its relevant verification. Installation, Android execution and native
execution now have successful local evidence; matching CI evidence is still required.

The validation changes are being committed on local branch `validation/test-quality`.
The maintainer authorized local commits and explicitly prohibited pushing. Hosted CI
evidence remains pending until publication is authorized.

| Open point | Classification | Current execution result |
| --- | --- | --- |
| Reproducible Stryker installation | Test infrastructure | Pinned installation and clean `npm ci` from the new tooling lockfile passed using Node 24.22.0. Stryker produced JSON/HTML and per-module results. |
| Mutation baseline and enforcement | Test quality | First real run reviewed; assertions strengthened. Two matching clean runs passed; all survivors reviewed and three module baselines enforced. Freshness guard binds acceptance to execution inputs and report digest. Required hosted checks await publication. |
| Review of the remaining suite | Test quality | All 371 test files have current assertion reviews (0 pending, 0 stale). Recorded gaps remain open, including SQL fakes in chat, ws-handlers and ws-agent-roundtrip, and 26 instrumentation suites without a device result. Seven type-only modules have reviewed exemptions; 619 production modules lack a module-level decision and 189 lack static import candidates. Newly reviewed modules have seeded-defect evidence but are not yet in Stryker scope. |
| Android unit test execution | Test infrastructure | All 425 tests passed across 75 XML reports, zero skips/failures/errors; XML guard passed. Two isolated Kotlin security defects were detected against an 18-test passing baseline. |
| Managed Node and Chromium failures | Application lifecycle and port-allocation defects | All 21 native tests passed with no skips after ready-endpoint allocation and awaited cleanup fixes. Earlier Win32/GPU failures no longer reproduce. Clean CI corroboration remains pending. |
| Recorded cross-platform CI results | Verification | GitHub inspected: existing revision's Validation run failed, Windows job was cancelled, no branch protection or rulesets exist. Candidate is on local branch `validation/test-quality`; no matching CI run exists. Windows and WSL Linux each passed 2,579 desktop tests. All 13 defect replays passed; hosted validation and required-check settings await publication approval. |

### 1. Make Stryker installation reproducible

1. On a runner with registry access and Node 24, run `npm run setup:mutation`. Retain
   the installation log and verify that the pinned core, Vitest runner, and Vitest versions
   resolve together. Diagnose registry denial separately from missing versions or peer
   dependency conflicts; the existing `EACCES` log establishes only a download failure.
2. Include `tooling/mutation/package-lock.json` after successful resolution. Change the
   repeatable setup command to `npm ci --prefix tooling/mutation --ignore-scripts
   --no-audit --no-fund`, and add that lockfile to CI's npm cache inputs. Verify installation
   from an empty tooling dependency directory on a disposable checkout.
3. Run `npm run test:mutation` for the three modules already in `stryker.config.mjs`.
   Resolve plugin loading, sandbox module resolution, related-test selection, and dry-run
   failures before interpreting scores. Confirm each selected module and its tests execute.

Close when a clean runner installs from the committed lockfile and produces nonempty
JSON, HTML, and summary reports for all three modules without setup failures.

### 2. Review the baseline, then enable enforcement

1. Review every surviving and uncovered mutation in provider resilience, token counting,
   and the chat reducer against an independently stated behavioral contract. Strengthen
   assertions or add missing behavior tests, then rerun the affected tests and mutations.
   Investigate timeouts and runtime errors separately; resolve pending results. Record
   compile errors and ignored mutations with reasons rather than treating them as detection.
2. Document equivalent mutations with their fingerprint and a specific justification in
   `scripts/test-quality/mutation-baseline.json`. Any other accepted survivor needs an
   explicit behavioral rationale in its baseline entry. Do not baseline operational failures;
   the reporting guard now rejects these even when their fingerprints are accepted.
3. After repairs, obtain two consecutive successful mutation runs against unchanged
   production code, tests, configuration, and dependency locks. Retain the revision,
   environment, reports, per-module counts, and review decisions for both runs. A repair
   or configuration change restarts the pair.
4. Review the candidate baseline, record the observed `cleanRuns`, and enable `reviewed`
   and `enforce` per module. Run `npm run check:mutation`. Check that score loss, a new
   unresolved mutation, an omitted enforced module, and a stale exemption each fail.
   Existing tooling tests cover these guards; extend them for any changed enforcement.
5. Make the reviewed mutation job a required pull-request check through repository
   settings. Require the eight-defect regression check on Windows and Linux.
   The workflow currently runs mutations on every pull request; retain that coverage
   initially, with weekly and manual runs, before considering selective execution.

Close when all three reviewed modules have two linked clean reports, enforcement is
enabled, and the required checks reject an intentional regression. Do not substitute
one repository-wide score for the individual module baselines.

### 3. Complete the remaining suite review

1. Regenerate `npm run test:inventory` at the revision being reviewed. Inspect indirect
   imports and assertions, and map production modules without tests as well as modules
   appearing in the inventory. Manually classify the inventory's `other behavior` group;
   import extraction and test labels alone do not establish coverage or usefulness.
2. Work in the following order. Add each reviewed TypeScript module to Stryker in a
   bounded batch, using the baseline procedure above before enforcing it.

   | Area | Starting points | Defects the tests must detect |
   | --- | --- | --- |
   | Credentials and authorization | `credential-vault`, `auth`, `safe-handle`, MCP sandbox profiles | Wrong identity, missing authorization, forbidden file access, credential disclosure |
   | Persistence | `database`, migrations, durable sync state | Lost writes, failed rollback, broken reopen or migration, lost pending work |
   | Process lifecycle | `process-tree`, Windows cleanup, tool hooks, deferred MCP work | Surviving descendants, premature completion, missing cleanup, excessive retries |
   | Synchronization | `standalone-sync`, chat events, Android outbox and continuity | Duplicate or reordered delivery, incorrect acknowledgement, lost restart state |
   | UI behavior | Production chat hooks, renderer interactions, Android ViewModels | Missing event wiring, incorrect state transitions, failed user actions |

3. Review all remaining groups after those priorities. For every test file, record its
   production entrypoints, independent behavioral expectations, runner, and remaining
   gaps. Consolidate tests that assert only against their own mocks or copied logic.
   For production modules lacking behavioral tests, add tests or record a specific,
   reviewed reason why a unit test would not provide useful protection.
4. Use Kotlin tests and isolated seeded defects for Android behavior, and the native
   integrations for Rust/Windows helper behavior. Keep the unmodified baseline passing;
   require each seeded defect to cause a relevant assertion failure. Record these results
   separately from Stryker scores and retain reproducible fault recipes.

Close when every inventoried file and relevant production module has a review decision,
all agreed assertion gaps are repaired, and each enforced module has reviewed evidence.
The initial three-module baseline closes point 2 independently of this broader review.

### 4. Execute and validate Android unit tests

1. Provision JetBrains JBR 21 and the SDK/build tools declared by the app and CI. Confirm
   Gradle actually selects that JBR; CI must override the repository's local Windows JBR
   path. Run the existing Android workflow command with dependency access, without
   `--offline`, to resolve `kotlin-stdlib-jdk8:2.2.10` and `stax-ex:1.8.1`. Preserve the
   dependency-resolution log; do not change versions merely to bypass an empty cache.
2. Run `:app:testDebugUnitTest --no-daemon --max-workers=2` from `android`, passing the
   provisioned JBR path as the workflow does. Resolve configuration/compiler failures
   as runner or build issues; investigate assertion failures against application behavior.
3. Keep the implemented workflow XML guard: count executed tests as total minus skipped,
   require zero failures/errors, and compare reported counts with actual testcase elements.
   Its Python tests reject missing XML, empty/all-skipped suites, failures/errors, inconsistent
   counts, unexpected roots and malformed XML. Run these guard tests in the Android job.
4. Retain JUnit XML and HTML reports, the JBR/SDK versions, command, revision, and any
   skipped-test reasons. Repeat on a clean CI runner to establish reproducible resolution.

Close when the job executes real unit tests successfully, the report guard rejects empty
or skipped-only runs, and the passing CI report is recorded. Link any application fixes
and their regression tests to the observed failures.

### 5. Diagnose the three Windows native failures

1. Reproduce on a clean Windows x64 CI runner using the existing native job: `npm ci`,
   `npm run build:mcp-sandbox`, `node scripts/test-quality/prepare-native.mjs`, then
   `npm run test:native`. Capture Windows, Electron, managed Node, Chromium, and helper
   versions/hashes, runtime paths, fixture directories, and process-launch diagnostics.
   Setup and stderr logs are now uploaded even when provisioning fails. Native diagnostics
   record binary hashes, runtime paths and direct launch controls alongside the test report.
2. For the two managed Node cases, trace the executable path, command-line quoting,
   working directory, environment, required files, and ACL grants into `CreateProcessW`
   in `mcp-sandbox/src/windows_backend.rs`. Verify the copied runtime and fixture archive
   before launch. Compare default and explicit working directories. Reproduce with the
   pinned runtime outside the helper as a diagnostic control, then inside the same
   AppContainer policy. Determine where the Win32 error 2 first occurs before fixing it.
3. For Chromium, first establish whether the same pinned browser starts outside the
   helper on the clean runner. Then compare the production helper launch, profile/cache
   access, child-process permissions, and GPU failures. A diagnostic control does not
   replace the integration test. Preserve the production isolation contract when fixing
   ACLs, launch arguments, or fixtures.
4. Classify each root cause with evidence: a bad fixture/provisioning step is a test
   infrastructure defect; incorrect production launch or isolation behavior is an
   application defect; a restriction specific to this execution environment requires
   successful reproduction on the supported Windows runner. Add a focused regression
   test for each fix and rerun the full native suite plus relevant unit tests.

Close when native SQLite and all three managed-runtime cases pass with no skips, the
Node probes still deny forbidden reads/writes, Chromium reopens in the same MCP session,
and cleanup leaves no fixture processes or directories. Record root causes and CI links;
a clean-runner pass alone does not explain the earlier local failures.

### 6. Record cross-platform results and close the record

1. Through the normal repository workflow, obtain validation for the exact revision
   under review. Record the commit SHA, workflow run/job links, OS/runtime versions,
   commands, passed/failed/skipped counts, and artifact locations for desktop Windows,
   desktop Linux, Android, native Windows, mutation, and documentation jobs.
2. Require discovery, all eight defect replays, typecheck, lint, build, and documentation
   checks to pass alongside desktop tests. Review skip reasons and verify that native
   tests execute without skips and Android reports actual executed tests.
3. Rerun affected jobs after fixes. Keep earlier failures visible as diagnostic evidence;
   use final reports from the same revision for acceptance. Keep the paired mutation
   reports and baseline review from point 2 linked to that candidate.
4. Once points 1–5 meet their closure criteria and the final CI evidence is recorded,
   transfer lasting runner and review instructions into the development guide, update
   the roadmap index, and remove this active plan according to the documentation lifecycle.

Start dependency provisioning for points 1 and 4 and Windows diagnosis in point 5 first.
Point 2 follows successful mutation setup; point 3 proceeds in bounded batches as runners
become available. Point 6 records evidence throughout and closes only after the others.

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
