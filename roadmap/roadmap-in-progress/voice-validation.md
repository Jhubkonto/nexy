---
maintainer: Repository maintainer
last_verified: "2026-12-01"
sources:
  - src/main
  - src/renderer/components
  - android/app/src/main/java/io/nexy/android
status: In progress
---

# Voice input and playback validation

## Remaining work

- On a physical Android device, reproduce the early-stop cases; test tap/hold recording,
  stop/cancel, short/long recordings, permission denial, interruption, background/resume,
  IME/inset changes, and transcription failures.
- Check desktop push-to-talk press/release, focus loss, shortcut collisions, floating mic
  placement, and cancellation. Confirm transcripts enter the intended conversation.
- Check speech playback stop/queue behavior, accessibility announcements, and fallback
  voices on both clients. Verify older paired-client retirement responses and preserved
  legacy data without reviving the removed Talk to Project surface.

## Verification evidence

The retirement record reports Talk to Project removal, shared voice capture/transcription,
floating microphone parity, and push-to-talk implemented; physical-device UX remained pending.
The superseded Voice Dock proposal's Conversation Mode is retired. Verify current voice paths
on running clients and record device/build details before closing this plan.
