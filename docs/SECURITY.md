---
maintainer: Repository maintainer
last_verified: "2026-12-02"
sources:
  - scripts/check-package-boundary.mjs
  - scripts/security-scan.mjs
  - electron-builder.yml
  - src/main/safe-handle.ts
  - src/main/project-paths.ts
  - src/main/ws-server.ts
---

# Security and package-boundary contract

NEXY source and release packages contain source code, documentation, licenses,
and synthetic fixtures only. They must not contain user/runtime state,
credentials, provider configuration, browser state, build output, or machine
paths.

## Runtime trust boundaries

`safe-handle.ts` accepts IPC only from an application-owned window's registered main frame
at the exact URL selected by `index.ts`. Packaged builds register their renderer file URL;
development builds register their configured Vite URL. Missing frames, subframes, unrelated
local files, and lookalike localhost names are rejected. Test fixtures register explicit mocks.

Companion pairing grants authenticated access to desktop-owned operations. mDNS carries no bearer
credential; QR/manual pairing carries the token and local TLS certificate fingerprint. Discovery
addresses are hints and cannot replace Android's trusted pin. Previously advertised tokens rotate
once on upgrade; see [pairing and upgrade behavior](guides/mobile-pairing.md#discovery-and-upgrades).

`project-paths.ts` checks lexical and real filesystem containment for directory browsing,
project file tools and managed publication. Existing targets and the nearest existing parent
of a new target must resolve inside an enabled source; broken links fail closed. File tools
repeat this check after asynchronous approval immediately before I/O. Tool approval authorizes
the operation but does not override source confinement.

CLI permissions and terminal execution have their own process-level authority. Project file
confinement does not sandbox arbitrary shell commands. External MCP server isolation follows
the [MCP sandbox contract](architecture/MCP_SANDBOX.md), independently of tool approval and
renderer identity. Provider credentials remain owned by the credential service and are removed
from portable synchronization payloads.

## Android Firebase configuration

`android/app/google-services.json` is a protected build input and is ignored by
Git. The checked-in `android/app/google-services.json.example` is documentation
only and contains no usable project credentials.

For a Firebase-enabled build, CI must expose the protected file through
`NEXY_FIREBASE_GOOGLE_SERVICES_PATH`, copy it to
`android/app/google-services.json` for the duration of the Gradle invocation,
and remove it in a cleanup step that runs on success and failure. Desktop
release builds require this input; debug/standalone builds may intentionally
remain FCM-disabled. The file must never be placed in a source archive, desktop
package, or release artifact.

The Android Build Dashboard uses the same contract when the desktop process is
started with `NEXY_FIREBASE_GOOGLE_SERVICES_PATH` set. It also discovers the
standard Android Studio SDK location, so `android/local.properties` is not
required. On Windows, for example:

```powershell
$env:NEXY_FIREBASE_GOOGLE_SERVICES_PATH = 'C:\path\outside\repo\google-services.json'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
npm run dev
```

Then run `assembleRelease` from Settings → Developer → Android. The dashboard
removes the temporary Firebase file after the build or cancellation.

Android signing remains environment-based through the existing
`NEXY_KEYSTORE_*` variables; keystores and signing passwords are never checked
in.

## Required checks

Run these checks before publishing or creating an archive:

```text
npm run security:scan
npm run check:package-boundary
```

The temporary Firebase contract can be used by CI as follows (the protected
path is never printed or committed):

```text
NEXY_FIREBASE_GOOGLE_SERVICES_PATH=/run/secrets/nexy-google-services.json node scripts/with-android-firebase.mjs -- ./gradlew assembleRelease
```

Build packages from a clean Git archive or the electron-builder allowlist, not
by archiving the repository directory.
