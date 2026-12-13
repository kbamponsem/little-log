---
id: LL-24
title: Pause and resume a running feed
status: Done
assignee:
  - '@kwabena'
created_date: '2026-12-13T07:17:34Z'
updated_date: '2026-12-13T07:46:05Z'
labels: []
dependencies: []
references:
  - web/src/components/sheets/ll-feed-sheet.ts
  - crates/core/src/model/entry.rs
  - crates/core/src/timer.rs
  - >-
    app/src-tauri/gen/android/app/src/main/java/app/littlelog/timer/TimerScheduler.kt
ordinal: 24000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A running feed currently only has Start and Stop. Real feeds get interrupted (a diaper change, a burp, a nap), and the parent should not have to split one feed into two entries or count the interruption in its duration. Pause must also be reachable from the Android live-feed notification, which today only offers Stop and Switch side. A running feed is a local draft until it stops, so the pause state can stay local during the session, but the finished event has to carry enough information for every peer to derive the same duration.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The feed sheet offers Pause while a feed runs and Resume while paused, and the elapsed clock is frozen while paused
- [x] #2 The Today feed tile shows the paused state and the frozen elapsed time
- [x] #3 Stopping a paused or resumed feed records a duration that excludes every paused interval
- [x] #4 A finished feed that included pauses is authored as one event carrying enough state for peers to derive the same duration
- [x] #5 The Android live-feed notification offers Pause while running and Resume while paused, and a paused notification shows a static elapsed time
- [x] #6 Switch side stays available while running, is hidden while paused, and Stop still works in both states
- [x] #7 Feeds created before this change keep their current durations and behaviour
- [x] #8 The SQLite migration from schema 15 to 16 preserves existing entries
- [x] #9 Rust tests cover pause, resume, finish arithmetic, validation and the payload round trip; web tests cover the elapsed helper
- [x] #10 web build and cargo test --workspace plus cargo clippy --workspace --all-targets -- -D warnings pass
- [x] #11 Manual Android check on emulator-5554: start a feed, background it, pause and resume from the notification, stop it, and confirm the saved duration excludes the paused interval
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add paused_at and paused_ms to Entry, EntryPayload and the SQLite schema (v16), with pause/resume/finish/elapsed helpers and validation.
2. Include pause state in ActiveTimer and the timer notification payload; update the Android TimerSpec/Scheduler to show Pause/Resume, freeze the clock while paused, and add pause/resume JNI actions that write the local draft.
3. Update the feed sheet and Today tile with Pause/Resume and elapsed-time handling; stop accounts for the open pause.
4. Make duration rendering (detail sheet, CSV, format helpers) exclude paused time and keep editing a paused/stopped feed coherent.
5. Add Rust and web tests; run web build, cargo test and clippy; build/install the Android app and exercise pause/resume from the notification if the emulator is healthy.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented pause/resume for a running feed, in the app and on the Android live notification.

Core: Entry gained paused_at (open pause while running) and paused_ms (completed pause total), plus pause/resume/finish and duration helpers. duration_ms now uses the pause instant as the effective end and subtracts paused_ms, so CSV, history rows and detail durations all exclude interruptions. Validation rejects a stopped-but-paused feed, negative/excess pause time, and pause fields on sleep/diaper/mood. EntryPayload carries paused_ms, so the one finished event lets every peer derive the same duration; schema v16 adds the two columns via an idempotent ensure_column migration.

Web: the live feed sheet has Pause/Resume, freezes its clock, clears the old interval on re-render, follows store changes while live, and closes if the feed is stopped elsewhere. The Today tile shows "Feeding paused" with a frozen elapsed time. Stopping from the sheet folds the open pause into paused_ms. Duration rendering and the detail-sheet minute fallback subtract paused time.

Android: ActiveTimer/TimerPayload carry paused_at/paused_ms. TimerSnapshot computes elapsed excluding pauses, posts Pause or Resume plus Stop (Switch side only while running), and shows a static "Paused HH:MM" row with showWhen/usesChronometer off. TimerActionReceiver gained PAUSE/RESUME broadcasts backed by new JNI pause/resume calls that edit the local draft, so a running feed still does not replicate until it stops.

Verified: cargo test --workspace (162 core + 31 record + 12 app + 3 sync), cargo clippy --workspace --all-targets -- -D warnings, cargo fmt --check, web vitest (17), web typecheck/build, and the Android release APK build. On emulator-5554: started a feed, backgrounded it, paused from the notification (text and action froze at 00:34, action changed to Resume), resumed from the notification (chronometer returned and actions changed to Pause/Stop/Switch side), paused again, stopped from the notification (notification removed), and confirmed the app closed the live sheet on focus. A second feed paused for 60+ seconds and then stopped from the sheet appears in History as 0h 0m, proving the paused interval was excluded from the saved duration.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Adds Pause/Resume to a running feed across core, web and the Android live notification. Pause state is a local draft while the feed runs; finishing folds it into paused_ms on the single replicated event, so all devices derive the same duration. Interface: feed sheet and Today tile show a frozen clock while paused, the notification offers Pause/Resume and hides Switch side while paused, and Stop still works from both the app and the notification. Verified with cargo test/clippy/fmt, web tests/typecheck/build, an Android release build, and an emulator-5554 run including a 60-second pause excluded from the saved duration.
<!-- SECTION:FINAL_SUMMARY:END -->
