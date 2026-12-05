---
id: LL-15
title: Cancel a running sleep
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-05T12:45:41Z'
updated_date: '2026-12-05T12:48:23Z'
labels: []
dependencies: []
type: feature
ordinal: 16000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A sleep started by accident currently has only Wake up, which records a nap. There is no way to undo the running session. Add a Cancel sleep action to the running-sleep sheet: first tap arms it, second tap discards the running sleep without saving a nap. For the new local live-session drafts this leaves no event and no sync; older event-backed sleeps use the normal delete path.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The running-sleep sheet shows a Cancel sleep action
- [x] #2 The first tap asks for confirmation and the second discards the running sleep
- [x] #3 Canceling a local live sleep removes the row and notification without creating an event
- [x] #4 Canceling an older event-backed sleep uses the normal delete path
- [x] #5 The sheet closes and Today returns to the idle Sleep tile
- [x] #6 Web typecheck/build passes and a manual emulator check confirms the running sleep is gone
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a two-tap Cancel sleep button to web/src/components/sheets/ll-sleep-sheet.ts while a sleep is running.
2. Wire it to store.deleteEntry(running.id); local drafts are discarded by the existing delete_entry path without an event, while event-backed sleeps keep the normal delete behaviour.
3. Reset the button/error state correctly and close the sheet on success.
4. Typecheck and build the web app, then test on the emulator: start a sleep, cancel it twice, and confirm Today is idle with no remaining sleep row or notification.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Added a two-tap Cancel sleep action to the running-sleep sheet. The first tap changes the button to 'Tap again to cancel'; the second calls store.deleteEntry on the running sleep. A local live draft is hard-deleted without an event; an older event-backed sleep takes the normal delete path. The sheet closes and Today returns to the idle Sleep tile.

Verified: web typecheck and production build passed. Android debug APK built and installed on emulator 5556. Started/observed a running sleep, opened the sheet, saw Cancel sleep, tapped it once to reach 'Tap again to cancel', tapped again, and the sheet closed with the Sleep tile idle. The database had no active (non-deleted) running sleep left, and dumpsys showed only the notification channels, no posted sleep notification.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added Cancel sleep to the running-sleep sheet with a two-tap confirmation. Canceling a local live sleep discards the draft without publishing an event; older event-backed sleeps use the normal delete path. The sheet closes and the Today Sleep tile returns to idle. Verified with web typecheck/build, an Android debug build, and an emulator walkthrough showing the armed confirmation, cancellation, idle tile, no active running-sleep row, and no posted sleep notification.
<!-- SECTION:FINAL_SUMMARY:END -->
