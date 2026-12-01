---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - package.json
  - scripts/package-electron.mjs
  - scripts/build-mcp-sandbox.mjs
  - src/main/index.ts
  - src/main/mcp-sandbox.ts
  - src/main/capability-service.ts
  - src/main/code-change/git-manager.ts
  - src/main/artifacts.ts
  - src/main/automated-workflow-executor.ts
  - src/main/context-compression.ts
  - src/renderer/components/OnboardingModal.tsx
  - src/renderer/components/settings/CliTab.tsx
  - android/app/src/main/java/io/nexy/android/data/StandaloneChatService.kt
---

# Nexy

Nexy is a local-first AI workspace for conversations, projects, agents, skills, a project wiki,
artifacts, and automation, on desktop and Android. Bring your own provider credentials or
use an installed CLI backend. No Nexy account or hosted backend is required.

Data is stored locally. Cloud-backed chat sends conversation context to the selected provider.

[Documentation](docs/README.md) · [Product help](docs/guides/nexy-help.md) ·
[Development setup](docs/guides/development.md) · [Open plans](roadmap/README.md)

## Features

- Chat with API providers or CLI backends; see the [model and provider catalog](docs/architecture/MODEL_CATALOG.md).
- Scope skills and MCP tools to conversations, projects, or agents.
- Review diffs, stage changes, and manage commits and branches in the project Git workbench.
- Create versioned artifacts and run automated workflows with review and approval steps.
- Manage conversation context with automatic history compression for longer chats.

## Install and run from source

Use **Node.js 22.13 or newer in the 22.x line, or Node.js 24.x**, and npm 10 or newer.
Native dependencies may require Python and a C++ compiler. Building the MCP sandbox helper
and packaging require Rust with Cargo and rustup, plus the platform build tools described
in the [development guide](docs/guides/development.md#prerequisites).
Linux MCP execution also requires `bubblewrap`.

```bash
git clone https://github.com/Jhubkonto/nexy.git
cd nexy
npm install
npm run build:mcp-sandbox
npm run dev
```

Installation runs `electron-builder install-app-deps` to rebuild native dependencies for
Electron. The helper build stages the sandbox required to launch external MCP server
processes; neither installation nor `npm run dev` builds it automatically.

First launch guides API provider setup and offers detected Claude and Codex CLI backends.
Supported CLI backends are Claude, Codex, and Hermes via ACP (Agent Client Protocol); each
requires its own installation, configuration, and authentication. Configure Hermes under
**Settings → CLI Tools**; see the [Hermes integration guide](docs/architecture/hermes-acp.md).

## Build and contribute

`npm run build` compiles the app; `npm run package` creates a distributable in `release/`.
See [development and release checks](docs/guides/development.md) for platform prerequisites,
commands, native-module troubleshooting, and validation before submitting a change.

Android can launch standalone with local storage and direct provider chat, and can pair
with desktop for synchronization and desktop capabilities. Git, shell/workspace operations,
CLI models, MCP execution, and automation execution require the paired desktop. See
[Android standalone mode](docs/guides/android-standalone.md) and
[pairing](docs/guides/mobile-pairing.md).

## License


Nexy is licensed under the [MIT License](LICENSE). This is a free and
permissive license: anyone, including an employer, may use, copy, modify,
redistribute, and commercially use a released copy, provided the required
copyright and license notices are retained.

The MIT license grants permission to use the software; it does not itself
assign copyright ownership to the person or organization using it. To the
extent the rights are owned by the author, the Nexy project and its original
copyright remain attributed to Julian Lacis. Ownership can nevertheless be
affected by employment contracts, contributions from other authors, or
mandatory law, so the project notice is not a substitute for an employment/IP
agreement.

The project may use a different license for a future release. A later license
change applies to that release and later releases; it does not revoke the MIT
rights already granted to recipients of an earlier MIT release. See the
[third-party notices](THIRD_PARTY_NOTICES.md).

Nexy does not include or grant access to Anthropic, OpenAI, Claude Code, or
Codex services. Users provide their own provider accounts, API keys, or local
CLI installations, and those services remain subject to their own terms.
