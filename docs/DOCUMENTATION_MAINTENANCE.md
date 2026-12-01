---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - scripts/check-docs.mjs
  - scripts/generate-nexy-help.mjs
  - package.json
---

# Documentation maintenance

## Topic ownership

[docs/README.md](README.md) is the complete entry point. Keep the root README focused on
installation and navigation. Each topic has one maintained home:

| Kind | Home | Update trigger |
| --- | --- | --- |
| User and contributor instructions | `docs/guides/` | Setup or user-visible behavior changes |
| Implementation and contracts | `docs/architecture/` | Runtime, persistence, interface, or security changes |
| Decisions | `docs/adr/` | A significant architectural decision or changed decision |
| Visual geometry and interaction baseline | `docs/ui/` | Shared UI contract changes |
| Active proposals and validation | `roadmap/` | Remaining work, status, or evidence changes |
| Legal/security records | Existing notices, `docs/licenses/`, `docs/SECURITY.md` | Dependency, packaging, or release requirements |

The default owner is the repository maintainer. Contributors updating a feature update its
guide/reference in the same change; the PR template links affected topics or states why the
change does not affect documentation. Use source paths and runtime discovery for inventories
instead of copying provider lists, command tables, migration counts, or package versions.

## Living references

Use YAML front matter with `maintainer`, a quoted ISO `last_verified` date, and repository-relative
`sources`. Verification means reading the relevant implementation and tests. A date does not
claim a live/provider/device test; record those results separately where needed. Update metadata
when checking the document, and name pending validation in the active plan. The initial
2026-12-01 metadata records this source reconciliation, not a release certification.

ADRs retain their decision dates/status and are superseded by a successor record. Legal notices
retain their established format. These records are indexed and link-checked without imposing
living-reference metadata.

## Plan lifecycle

- `Proposed` or `Deferred`: `roadmap/roadmap-new/`.
- `In progress`: `roadmap/roadmap-in-progress/`, including implemented work awaiting validation.
- Defect plans may use `roadmap/bugs/bug-new/` or `bug-in-progress/` with the same status rules.

Each plan has the living-reference metadata, a `status`, **Remaining work**, and
**Verification evidence**. Evidence distinguishes source inspection, historical test reports,
new automated results, and live/device results. Replace stale implementation recipes when
extracting unfinished work. On completion or retirement, transfer durable behavior/decisions
into a reference or ADR, update incoming links, and delete the plan. Git holds the history.

## App help and checks

Edit [the app-help source](guides/nexy-help.md), then run `npm run generate:help`.
The generator keeps `NEXY_HELP_CONTENT` and `read_nexy_help` topic headings compatible;
repository metadata is not included in the exported help text.

Run `npm run check:help`, `npm run test:docs`, and `npm run check:docs` before submitting.
The checker validates local Markdown links and headings, index reachability, metadata/source
paths, and plan status/folder consistency. It checks tracked and new nonignored Markdown,
not external website availability. CI runs the same commands. Follow the
[release checklist](guides/development.md#validation-and-release-checklist) before packaging.
