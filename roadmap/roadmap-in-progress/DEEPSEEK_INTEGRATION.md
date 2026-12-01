---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main/providers
  - src/main/provider-registry.ts
  - android/app/src/main/java/io/nexy/android/data/StandaloneChatService.kt
status: In progress
---

# DeepSeek validation and pricing

## Remaining work

- Verify live desktop chat, Flash image input, text-only fallback, thinking controls,
  cancellation, usage, and paired Android with a DeepSeek credential.
- Verify standalone Android credential setup, model discovery, chat, thinking, and Flash
  image input. Run Android unit tests and assembly with the configured Gradle dependencies.
- Add accurate standalone pricing for cache hits and peak/off-peak usage when the returned
  usage fields permit it; keep unknown costs visibly estimated.
- Rerun the affected main-process suites and triage current failures. The previous report
  counted 27 failures in seven files; remeasure rather than treating that count as current.

## Verification evidence

The previous integration record reports desktop provider/credential discovery, reasoning,
cached-token usage, images/OCR fallback, output budgets, and token-limit recovery implemented,
with 240 focused tests and type checking passing at that time. Android direct DeepSeek is
present in `StandaloneChatService.kt`. Those historical checks do not replace live provider
and device validation. The [catalog reference](../../docs/architecture/MODEL_CATALOG.md)
describes the maintained provider behavior.
