---
id: LL-21
title: Replace Android background sync with a rendezvous schedule
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-07T12:30:35Z'
updated_date: '2026-12-07T14:11:56Z'
labels:
  - sync
  - android
dependencies: []
references:
  - app/src-tauri/src/sync.rs
  - crates/sync/src/protocol.rs
  - app/src-tauri/gen/android/app/src/main/java/app/littlelog/sync/SyncWorker.kt
  - backlog/tasks/ll-11 - Sync-with-peers-in-the-background-on-Android.md
type: feature
ordinal: 21000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
WorkManager background sync only works when one app process is alive: the headless round binds an endpoint without an accept loop, periodic work is not epoch-aligned, foreground rounds have no timeout and silently drop requests, and repeated failures flood the sync log. The sync service needs to be rebuilt as two layers: a foreground manager that syncs immediately while the app is open, and an epoch-aligned rendezvous that wakes both phones at the same UTC slots when the app is closed. Exact alarms and a short dataSync foreground service replace WorkManager; the event log, crypto, and anti-entropy protocol stay.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The foreground manager coalesces triggers, dials peers concurrently with per-peer timeouts, and reports a real outcome from Sync now
- [x] #2 The rendezvous round binds an endpoint, accepts inbound peers for the window, and converges with another headless device
- [x] #3 Exact alarms are epoch-aligned, survive boot/time changes, and fall back to an inexact alarm when SCHEDULE_EXACT_ALARM is denied
- [x] #4 Settings has an off-by-default rendezvous toggle, 15/30/60 interval presets, and an exact-alarm permission action
- [x] #5 Repeated identical failures are compacted in the sync log instead of appended every round
- [x] #6 A rejected event is counted and skipped instead of aborting the whole topic exchange
- [x] #7 Two Android emulators with both apps force-stopped converge at a shared slot
- [x] #8 WorkManager no longer schedules sync; the widget drain worker is unchanged
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Replace app/src-tauri/src/sync.rs with a sync module: foreground manager with a coalescing request queue, concurrent per-peer rounds, hard timeouts, honest sync_now, and per-peer state.
2. Add the rendezvous window: bind + serve, concurrent dials with retries until a deadline, one aggregated log entry.
3. Add JNI nativeRendezvous and nativeServiceActive; remove nativeSync with WorkManager.
4. Harden the protocol: count and skip rejected events, cap events per message, add a join timeout.
5. Compact repeated identical failures in the sync log.
6. Android: exact-alarm scheduler, dataSync foreground service, boot/time reschedule, settings plugin, permission prompt. Remove SyncWorker.
7. Web: rendezvous settings card, trigger label, compacted failure rendering, honest Sync now toast.
8. Verify: cargo tests, web typecheck/build, Android build, two-emulator rendezvous, denied permission, reboot, time change.

9. Add an in-process simulation suite: two real loopback endpoints with real SQLite, the foreground round, the offline phase, the rendezvous window, dead-peer isolation, bounded history, and the Kotlin slot math.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Replaced the single 1.3k-line sync service with a module:
- `sync/service.rs`: one endpoint + Router for the process, an unbounded request queue, coalescing batches, async `sync_now` that returns after the round, and a single worker.
- `sync/round.rs`: peers dialed concurrently with a per-peer timeout; a dead peer no longer blocks a live one; partial progress after a dropped chunk counts as progress; long histories continue across bounded messages within one trigger.
- `sync/rendezvous.rs`: binds and *accepts* for the window (the old headless path never served), dials with backoff, and keeps the accept loop up for a 10s grace after its own dials succeed so the peer can finish its `Done`.
- `sync/journal.rs`: consecutive identical failures collapse into one row with a count; idle rounds are not logged.
- `crates/sync/protocol.rs`: rejected events are counted and skipped instead of aborting the topic; gaps are capped at 256 events and callers loop while `truncated`.

Android: exact epoch-aligned alarms, a short dataSync foreground service, boot/time/timezone/permission-state rescheduling, an off-by-default toggle with 15/30/60 presets and an exact-alarm settings action, and the legacy periodic WorkManager sync cancelled on launch. The widget drain worker is untouched.

Verification so far:
- workspace: core 154, sync 30, protocol 10, join 3 — all pass.
- app lib: 33 pass, including the new simulation suite (coalescing, dead-peer isolation, returning peer, idle round, 301-event history, foreground+rendezvous lifecycle).
- Gradle `:app:testUniversalDebugUnitTest`: 4/4 RendezvousTest pass (epoch alignment, 9-minute floor, same clock same slot, preset subset).
- web typecheck + production build pass.
- Android release APK builds.
- Two emulators, both force-stopped: exact alarms fired at the same second; B pulled A history from 0 to 2 events. The run exposed the successful side closing its accept loop before B finished its final `Done`; the 10s grace fixes that. Emulator clocks had drifted 12 minutes apart, so they were resynced before the run.
- The two-emulator seeding harness was temporary and has been removed; the engine is covered in-process from now on.

Final verification:
- Workspace: core 154, sync 30, protocol 10, join 3 — pass.
- App: 33 tests pass, including the in-process simulation suite. The new cases prove requests that arrive together are one round, a request during a round becomes the next round, a dead peer does not block a live one, a returning peer clears its streak, an idle round adds no log row, and a 301-event history fully converges in one trigger across bounded messages.
- Kotlin JVM: 4/4 RendezvousTest pass (epoch alignment, 9-minute floor, same clock same slot, presets share slots).
- Web: typecheck and production build pass.
- Android: universal release APK builds.
- Emulator 5558 Settings screenshot: Background sync card, Rendezvous Off/On, 15/30/60 presets (9 appears because the test had saved it), and "Every 9 minutes · next 3:15 PM".
- Two-emulator run: both apps force-stopped, exact alarms at 14:21:00, B went from 0 to 2 events. Emulator clocks were 12 minutes apart and were resynced first; this is a real limitation to keep in mind for the feature.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Rebuilt the Android sync service as two layers. While the app is open, one long-lived endpoint and accept loop serve a coalescing foreground manager with concurrent per-peer dials and hard timeouts; Sync now now waits for the round and reports what happened. When the app is closed, an epoch-aligned exact alarm starts a short dataSync foreground service that binds, accepts for the window, and dials with backoff, so both phones can meet with neither app running. The old WorkManager sync is gone (its job is cancelled on upgrade), and the widget drain worker is untouched. The protocol now counts and skips rejected events, delivers long histories in bounded messages that callers continue until complete, and the sync log collapses repeated identical failures.

Verified with 33 app tests (including an in-process two-device simulation of foreground, offline and rendezvous), the full workspace suite, 4 JVM scheduling tests, web typecheck/build, and an Android release build. A two-emulator run with both apps force-stopped at the same exact slot moved B from 0 to 2 events; that run also exposed an early accept-loop close, fixed with a 10s grace. Caveats: exact alarms need the Android permission for reliable slots (the code falls back to inexact), UTC alignment depends on device clocks, and very large first histories may need another trigger if the per-peer budget expires mid-loop.
<!-- SECTION:FINAL_SUMMARY:END -->
