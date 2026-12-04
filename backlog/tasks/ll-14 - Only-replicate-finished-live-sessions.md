---
id: LL-14
title: Only replicate finished live sessions
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-04T19:53:19Z'
updated_date: '2026-12-04T20:17:17Z'
labels: []
dependencies: []
type: bug
ordinal: 15000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A live feed or sleep start is currently authored as an event and synced immediately. If the start reaches a peer but the stop never does, the peer shows an orphaned running session forever. Live starts should stay local as a draft, and exactly one finished event should be authored and replicated when the session ends. The widget Sleep/Wake path currently writes rows without events at all, so it needs the same finished-event behaviour.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Starting or editing a live feed or sleep in the app stores a local running entry without appending an event or starting a sync
- [x] #2 Stopping a live session authors exactly one finished event and syncs it; peers receive only the completed entry
- [x] #3 A local running session survives an app restart and can still be stopped
- [x] #4 Deleting a local running session removes it locally without publishing a delete event
- [x] #5 Widget Sleep/Wake follows the same rule: the start stays local and the wake authors the finished event; a widget-started feed stopped through the app or notification also authors it
- [x] #6 Tests cover no event on start, one event on finish, reopening the database, discard, and the widget paths
- [x] #7 Manual two-device check: device B does not show device A's running session, then receives the finished entry after A stops
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add save_local_entry and discard_local_entry to crates/core/src/repo.rs for rows that are deliberately not yet in the log.
2. In commands::save_entry, detect a live feed/sleep with no events for its entry and store it locally; skip sync. Keep the existing event path for finishes and point-in-time entries.
3. In commands::delete_entry, discard a local draft without authoring a delete event; keep event deletion for entries that exist in the log.
4. In pending::drain_into, author events for entries that are finished (or point-in-time) while leaving live starts local; use the device key and clock.
5. Add core/app tests for local draft creation, restart, finish, discard, and widget start/finish, then build and verify the two-device behaviour.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented local live-session drafts. Repo now has save_local_entry (row only, no event) and discard_local_entry (refuses if any event exists). The app save_entry path stores a running feed/sleep locally and skips sync; the stop authors the first event. delete_entry discards a draft without a delete event. The widget Sleep/Wake path now authors the finished sleep event while the start stays local.

Tests: core 151 passed, including local draft persistence across reopening the database, one-event finish, discard refusal once events exist, and widget Sleep-to-Wake event; app 17 passed; workspace all passed. Manual two-device check on emulators 5556 and 5558 with the Android debug build: started a sleep and a feed on A, confirmed each had 0 events and B had no row after Sync now; stopped each on A, confirmed A had exactly one Create event and B received that finished row after Sync now; force-stopped and relaunched A while a sleep was running and the draft was still there. Note: legacy widget Pee/Poop point-in-time shortcuts still use the existing local-row path and do not sync; that is a separate pre-existing gap.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Live feed and sleep starts stay local until they finish. A running session is stored as a draft row with no event, so a peer cannot receive a start without a stop. Stopping it authors one finished Create event and syncs that; deleting a draft removes it without a tombstone. The widget Sleep/Wake path now authors the finished sleep while the start remains local.

Verified with 151 core tests, 17 app tests, and all workspace tests. On two emulators: a sleep and a feed started on A had zero events and did not appear on B after Sync now; after stopping, A had one Create event and B received the finished row. A running sleep also survived force-stop and relaunch. Follow-up: legacy widget Pee/Poop shortcuts are still local-only rows (pre-existing, separate from live sessions).
<!-- SECTION:FINAL_SUMMARY:END -->
