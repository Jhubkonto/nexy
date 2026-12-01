---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - design/nexy-8bit-theme.json
  - src/renderer/styles
  - android/app/src/main/java/io/nexy/android/ui/theme
status: In progress
---

# Visual style and geometry validation

## Remaining work

- Capture Classic and 8-bit in light and dark on desktop and Android using the
  [baseline matrix](../../docs/ui/8bit-baseline/README.md). Include empty/populated chat,
  active generation, tool approval, projects, settings, and offline/error states.
- Overlay geometry captures at the specified viewports, zoom, and Android font scales;
  verify panel bounds, modal/sheet bounds, keyboard focus, touch targets, and screen readers.
- Verify theme switching and persistence, Classic motion, 8-bit loading cues, reduced-motion
  behavior, and disabled system animations on physical devices.
- Run current theme generation, contrast, geometry/behavior, motion-policy, and Android build
  checks; resolve failures or identify their owners with reproducible evidence.

## Verification evidence

The prior restyle plan records shared tokens, semantic icons, component migration, launcher
assets, Classic/8-bit style selection, and theme-specific loading/motion implemented. Its
remaining gates were manual captures and baseline acceptance across four visual combinations
per platform. Historical command results are not fresh device acceptance; use the baseline
and current theme tests to record new results.
