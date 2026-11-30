---
id: LL-13
title: Add an in-app sync log viewer
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-11-30T14:57:16Z'
updated_date: '2026-11-30T15:51:05Z'
labels: []
dependencies: []
type: feature
ordinal: 14000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Background sync now runs without the UI, but the only way to see what happened is logcat. Add a small, persisted sync log that records each round (foreground, background, join) with peer outcomes and errors, and a Settings action that opens a readable log sheet. Keep the log bounded so it cannot grow without limit.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Each completed sync round appends a persisted entry with timestamp, trigger, totals, per-peer results, and errors
- [x] #2 The log keeps only the most recent 50 rounds
- [x] #3 Settings exposes a View log action that opens a sheet listing rounds newest first
- [x] #4 A sync that reaches no peers and a failed round both appear with a clear empty/error state
- [x] #5 Corrupt log lines are skipped rather than breaking the viewer
- [x] #6 A Copy log action copies a readable plain-text version
- [x] #7 Rust tests cover append, trim, read order, and malformed lines
- [x] #8 Manual Android check opens the sheet and shows a real background round
- [x] #9 The log sheet pages through rounds (5 per page) instead of rendering the whole history at once
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add SyncLogEntry types, a bounded JSONL store (sync_log.jsonl), and append/read helpers in app/src-tauri/src/sync.rs.
2. Record foreground, background, no-peer, join, and hard-failure rounds from the existing sync paths.
3. Expose sync_log over Tauri IPC and through the web repository/adapter.
4. Add a Settings View log chip and a sync-log sheet that renders recent rounds newest first, with empty/error states and Copy.
5. Page the log sheet at 5 rounds per page with Newer/Older controls and a page indicator.
6. Add Rust tests for append, 50-entry trimming, newest-first reads, and malformed lines; build the web app and Android APK, then verify the sheet on the emulator against a real background round.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented the persisted sync log in app/src-tauri/src/sync.rs as bounded JSONL (sync_log.jsonl, newest 50 rounds). Foreground, background, join, no-peer, and hard-failure paths append timestamp, trigger, totals, per-peer results, and errors. Added the sync_log Tauri command, web model/adapter/repository methods, a Settings View log chip, and ll-sync-log-sheet with 5 rounds per page, Newer/Older controls, page indicator, empty/error states, and Copy.

Also added the project rule in AGENTS.md to use moment for date handling and installed moment for the new UI. The new sheet contains no native Date usage.

Verified: app cargo tests 17 passed (7 sync tests), workspace tests passed, web typecheck and build passed, Android debug APK built. On the now-visible emulator 5558: Settings showed View log; the sheet listed 21 rounds across 5 pages (5 per page), page 1 and page 2 were exercised with Older/Newer, a real background round appeared, a timed-out round rendered in red with 'timed out after 30s', and Copy put the plain-text log on the Android clipboard.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added an in-app sync log. Rounds are persisted to a bounded sync_log.jsonl (newest 50) with trigger, timestamp, totals, per-peer counts, and errors; foreground, background, join, no-peer, and hard-failure paths all record. Settings now has View log, which opens a sheet with 5 rounds per page, Newer/Older controls, a page indicator, empty/error states, and Copy.

Verified with 17 app tests (including 7 sync tests), workspace tests, web typecheck/build, and an Android debug APK. On the visible Android emulator: 21 rounds paged across 5 pages, a real background round and a timed-out failure displayed correctly, and Copy placed the plain-text log on the system clipboard.

Also added the project rule to use moment for date handling and installed moment; the new log sheet uses moment rather than native Date.
<!-- SECTION:FINAL_SUMMARY:END -->
