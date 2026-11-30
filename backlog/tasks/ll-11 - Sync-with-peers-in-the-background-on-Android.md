---
id: LL-11
title: Sync with peers in the background on Android
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-11-27T09:18:27Z'
updated_date: '2026-11-30T14:53:29Z'
labels: []
dependencies: []
references:
  - app/src-tauri/src/sync.rs
  - >-
    app/src-tauri/gen/android/app/src/main/java/app/littlelog/widget/WidgetDrainWorker.kt
  - PLAN.md
ordinal: 11000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Sync today only runs while the app process is alive: sync_in_background spawns a round when the app opens and after something is logged, and the Settings note says so. If both phones are closed nothing replicates, so a parent who logs a feed and pockets the phone does not reach the other device until someone reopens the app. PLAN.md §4 already asks for Android sync on a WorkManager schedule. The widget drain shows the pattern is viable: WorkManager starts the app process with no activity and JNI opens SQLite directly, so a scheduled sync can follow it, but it needs a headless entry point because AppState and the Tauri UI are not there.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A WorkManager job completes a full anti-entropy round with the known peers with no activity or WebView open
- [x] #2 The schedule is periodic at the platform minimum (15 minutes) and keeps a retry with backoff after a failed round
- [x] #3 Scheduled work survives the app being killed and the device rebooting
- [x] #4 The job runs only when a network is available and does not require charging or an unmetered connection
- [x] #5 A foreground round and a scheduled round never run against the same peer at the same time
- [x] #6 The last successful background round updates last_synced_at, and Settings shows it after reopening the app
- [x] #7 A failed round is logged and retried without crashing the app process
- [x] #8 Manual Android check: log on device A, close the app on device B, wait for a scheduled run, reopen B and see the entry without using Sync now
- [x] #9 The Settings note describes the new schedule instead of saying sync only runs on open and after logging
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a headless sync entry point in app/src-tauri/src/sync.rs that opens the database, binds an iroh endpoint from the device key, and runs sync_once against every stored peer.
2. Coordinate foreground and scheduled rounds with a process-wide round guard, and reuse the live SyncService endpoint when the app process already exists.
3. Persist SyncStatus to sync_state.json after each completed round and load it when SyncService starts, so last_synced_at survives a restart.
4. Expose the headless path to Android as SyncBridge.nativeSync via JNI.
5. Add a 15-minute periodic WorkManager SyncWorker with a connected-network constraint and exponential retry backoff; schedule it from MainActivity and after boot.
6. Update the Settings sync note to describe the schedule.
7. Add Rust tests for state persistence and a no-peer headless round, then verify with cargo tests, the web typecheck/build, an Android build, and emulator checks.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented the headless sync path in app/src-tauri/src/sync.rs: a process-wide round guard, reuse of the live SyncService endpoint when present, a 30s per-peer timeout, per-peer outcome reporting, and sync_state.json persistence so last_synced_at survives a restart. Added SyncBridge.nativeSync JNI and a 15-minute periodic SyncWorker with a connected-network constraint and exponential backoff; scheduled it from MainActivity and after boot. Updated the Settings note. Verified: app cargo check; 4 sync unit tests; workspace tests; web typecheck and build; Android debug APK builds for x86_64 and arm64. Emulator 5556 scheduled the WorkManager job with a CONNECTED-only constraint and no charging requirement, and a forced run wrote sync_state.json with no activity. Pending: two-device background check and failure/retry check.

Final verification:
- app cargo tests: 15 passed, including 5 sync tests (state persistence, no-peer round, all-failed round, partial success, round guard).
- workspace tests: core 30, sync 8, join integration 3, all passed.
- web typecheck and production build passed.
- Android debug APK built for arm64 after the final change.
- Emulator JobInfo showed a 15-minute periodic job with CONNECTED-only network, charging=false, and exponential backoff starting at 10s.
- Two-device check (emulators 5556 and 5558): logged a diaper on A, left B backgrounded with no activity, the scheduled worker pulled exactly one event, and B's database went from 32 to 33 entries with one diaper. sync_state.json showed the peer ok, received 1, and an updated last_synced_at. Reopening B showed 1 diaper without pressing Sync now.
- Failure path: with A unreachable the worker logged 'timed out after 30s' and returned RETRY twice (10s then 20s backoff); the process stayed alive and the next retry succeeded once A was reachable.
- Reboot check: after rebooting B, WorkManager logged BOOT_COMPLETED and restored the SyncWorker job.
Caveat: the scheduled round still needs a reachable peer. If both app processes are completely gone, there is nothing to dial until an always-on peer (LL-2) exists.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Implemented Android background sync. Added a headless round in app/src-tauri/src/sync.rs with a process-wide round guard shared by foreground, join and scheduled paths, live-endpoint reuse, per-peer 30s timeouts, and sync_state.json persistence. Added SyncBridge.nativeSync JNI, a 15-minute periodic SyncWorker with a CONNECTED-only network constraint and exponential backoff, scheduling from MainActivity and after boot, and updated the Settings note.

Verified with 15 app tests, all workspace tests, web typecheck/build, and an Android debug APK. Two-emulator check: a diaper logged on device A reached backgrounded device B through a scheduled run (32 to 33 entries, peer ok, received 1) and appeared when B was reopened without Sync now. Failure path logged a timeout and returned RETRY with backoff, then succeeded on retry. WorkManager restored the job after reboot.

Limitation: a scheduled round still needs a reachable peer. If both app processes are completely gone, there is nothing to dial until an always-on peer (LL-2) exists.
<!-- SECTION:FINAL_SUMMARY:END -->
