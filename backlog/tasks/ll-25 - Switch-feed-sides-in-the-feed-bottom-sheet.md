---
id: LL-25
title: Switch feed sides in the feed bottom sheet
status: Done
assignee:
  - '@kwabena'
created_date: '2026-12-18T10:34:46Z'
updated_date: '2026-12-18T10:44:03Z'
labels: []
dependencies: []
references:
  - web/src/components/sheets/ll-feed-sheet.ts
  - app/src-tauri/src/widget.rs
ordinal: 25000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The running feed bottom sheet can pause and stop a breast feed, but it cannot move the feed to the other breast. The Android timer notification already supports switching sides via the shared core/widget path, so the sheet is now the missing place to do it while looking at the feed. Switching must keep the parent experience continuous while keeping each side as an ordinary entry that replicates.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A running breast feed sheet offers a Switch side action when the feed is not paused
- [x] #2 Switching sides closes the current half at the switch instant and starts the other side at the same instant with no gap or overlap
- [x] #3 After switching, the sheet stays open showing the new side and the Today tile continues the running feed
- [x] #4 Switching is not offered for paused feeds, bottles or solids
- [x] #5 Switching twice produces one entry per half and the duration of each half is preserved
- [x] #6 Web typecheck, tests and build pass, and cargo test --workspace plus cargo clippy --workspace --all-targets -- -D warnings pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a live-sheet Switch side action for running, unpaused breast feeds.
2. Switch by closing the current local draft into one event and opening the other side as a new local draft at the same instant, matching the notification/widget path.
3. Keep the sheet open on the new side and verify web tests/build and Rust workspace tests/clippy before releasing v0.1.22.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented Switch side on the running feed sheet for unpaused breast feeds. AppStore.switchFeedSide closes the current local draft into the first event and opens the other side as a new local draft at the same instant, mirroring the notification/widget path; the sheet stays open on the new side and ignores the internal id change. Added helpers oppositeBreastSide/finishFeed and tests covering switch, switching back, durations, paused/bottle/solids refusal and same-ms clamping. Added the label to all six locales. Web tests (23 passed), typecheck and build pass; cargo test --workspace (162 core + 31 repo + 12 sync + 3 join), cargo clippy --workspace --all-targets -- -D warnings, cargo fmt --check and cargo test --manifest-path app/src-tauri/Cargo.toml (34 app) pass. Browser MCP was paused and no Android emulator was attached, so the sheet was not clicked manually in a browser.

Headless Chrome UI check against the Vite preview page: running breast left sheet showed Stop feeding / Pause / Switch side; tapping Switch side kept the sheet open on Breast right and Today kept showing Feeding with its clock; a second switch returned to Breast left; pausing hid Switch side and resuming restored it; a bottle and a solids feed did not show Switch side.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added Switch side to the running feed bottom sheet for unpaused breast feeds. AppStore.switchFeedSide closes the current local draft into one event and opens the other side as a new local draft at the same instant, mirroring the notification path; the sheet stays on the new side, Today keeps counting, and each half keeps its own duration and replicates as an ordinary entry. Added translated labels in all six locales and tests for switching, switching back, paused/bottle/solids refusal and same-millisecond clamping. Verified with web tests/typecheck/build, Rust workspace tests/clippy/fmt, app shell tests, and a headless Chrome pass over the preview UI.
<!-- SECTION:FINAL_SUMMARY:END -->
