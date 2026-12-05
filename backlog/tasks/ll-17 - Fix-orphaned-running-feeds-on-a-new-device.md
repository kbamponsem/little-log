---
id: LL-17
title: Fix orphaned running feeds on a new device
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-05T13:41:56Z'
updated_date: '2026-12-05T13:49:20Z'
labels: []
dependencies: []
type: bug
ordinal: 18000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Old versions authored live feed and sleep starts as events. Those open events stay in the log forever, so a device that joins later projects them as running sessions. With several stale feeds it takes several Stop taps, one per event. Since live sessions are local drafts now, an open feed/sleep event from the log is always a leftover and should be pinned shut when projected. Existing rows need the same repair through a schema migration.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A device joining a log with legacy open feed events sees no running feed
- [x] #2 A device joining a log with legacy open sleep events sees no running sleep
- [x] #3 All stale open events are handled at once; no per-event Stop taps
- [x] #4 Existing databases repair their event-backed open feed and sleep rows on migration
- [x] #5 Tests cover projection of legacy open feed and sleep events and the running-session queries
- [x] #6 Core, app, and workspace tests pass, and the behavior is checked on Android
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Normalize projected event-backed open feed/sleep sessions to a finished end in projection::resolve (local drafts are not projected and stay running).
2. Add schema v14 to pin existing event-backed open rows shut, using recorded minutes when available and a ten-minute default for feeds; sleeps get a one-millisecond end.
3. Update the architecture status to schema v14.
4. Add projection tests for legacy open feeds and sleeps arriving from a peer, and verify running_feed/running_sleep stay empty.
5. Run core, app, and workspace tests, then check the joined-device behaviour on Android.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Normalized legacy open sessions at projection time: an event-backed open feed is pinned to its recorded minutes (or ten minutes when no minutes), and an event-backed open sleep to one millisecond. Local drafts are not projected, so they stay running. Schema v14 applies the same repair to existing event-backed open rows. Also fixed switch_feed_side so the new half is saved as a local draft instead of an open event.

Tests: core 154, app 17, workspace all pass; clippy/fmt pass. Android debug build installed on emulators 5556 and 5558; both databases migrated to schema 14 and an existing local sleep draft remained open, so the migration does not close live drafts. The legacy-open-event join is covered by a two-peer core test because the test devices had no old open feed events left to reproduce end-to-end.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Fixed orphaned running feeds/sleeps from pre-local-draft logs. Projection now pins any event-backed open feed or sleep shut, while local drafts remain running; schema v14 repairs existing rows. Feed-side switching now creates the new half as a local draft. Verified with 154 core tests, 17 app tests, workspace/clippy/fmt, and an Android migration check on two emulators. The join path is covered by a two-peer core test.
<!-- SECTION:FINAL_SUMMARY:END -->
