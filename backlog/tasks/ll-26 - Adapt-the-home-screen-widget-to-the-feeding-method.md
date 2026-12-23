---
id: LL-26
title: Adapt the home-screen widget to the feeding method
status: Done
assignee:
  - '@kwabena'
created_date: '2026-12-23T16:58:03Z'
updated_date: '2026-12-23T17:28:38Z'
labels: []
dependencies: []
ordinal: 26000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The home-screen widget currently has one Feed button that opens the feed sheet. Parents who breastfeed want faster one-tap start/stop for each side, while bottle or solids feeders want the matching quick-feed button instead. Add a device-local feeding method setting and make the widget's feed buttons follow it: breastfeeding shows Left and Right buttons; bottle and solids show a single matching button. Tapping a feed button starts that feed as a local draft without opening the app, changes the button's colour while it runs, and tapping the same button again stops the feed and publishes the finished session.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Settings has a device-local feeding method choice with Breastfeeding, Bottle and Solids; the default is Breastfeeding
- [x] #2 The chosen feeding method is persisted in device_settings and never replicated
- [x] #3 With Breastfeeding selected the home-screen widget shows Left and Right feed buttons alongside Diaper, Sleep and Wake Up
- [x] #4 With Bottle or Solids selected the home-screen widget shows the matching single feed button
- [x] #5 Tapping a widget feed button starts that feed in the background without opening the app
- [x] #6 While a feed is running its widget button changes colour and tapping it again stops the feed
- [x] #7 Stopping a feed from the widget authors the finished session event so it replicates
- [x] #8 Tapping a different feed button while one is already running does not start a second feed or replace the running one
- [x] #9 Core tests cover feeding-method persistence, widget state, feed start/stop toggling and idempotent replay
- [x] #10 Web typecheck/build, Rust tests/clippy/fmt and the Android Kotlin build pass
- [x] #11 The widget shows a large live elapsed timer for the running feed (or sleep) and hides it when stopped
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Core: add FeedingMethod enum, device_settings migration/accessors, widget_state fields and widget feed toggle/idempotency in pending.rs.
2. Web: expose feeding method through storage/repository/store and add the Settings card with translations.
3. Android: render widget feed buttons from feeding method/running feed, add Solids action/icon, and keep the widget redraw path.
4. Tests and verification: add Rust/core tests, update pending tests, run cargo fmt/test/clippy, web typecheck/build/tests, and Android Kotlin build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented core FeedingMethod enum + device_settings migration, widget state fields (feeding_method, running_feed_kind), and widget feed start/stop toggling. Added Settings card with six locale translations and storage/repository/store wiring. Updated Android Glance widget to render dynamic feed buttons with running colour and added the Solids action/icon. Verified web typecheck/tests/build, cargo fmt/clippy/workspace+app tests, Kotlin compile, and the Settings card in the browser phone-width preview (French locale). Native widget emulator check in progress.

Emulator verification on little-log-pixel (arm64 debug APK): settings card shows Breastfeeding/Bottle/Solids and persists the choice; widget shows Left/Right + Diaper/Sleep/Wake Up for breastfeeding, Bottle and Solids single buttons for the other methods; tapping a feed button starts it without opening the app, turns it gold with the other side disabled, and a second tap stops it and restores the normal colour. Verified finished feed events are authored (sqlite create event check). Found and fixed a Glance recomposition issue: WidgetUpdater now bumps a Preferences revision via updateAppWidgetState and LittleLogWidget subscribes with currentState(), so updates arriving while a Glance session is open redraw immediately. Built debug APK and killed the emulator after testing. Browser preview left running at http://localhost:5173/preview.html.

Follow-up: added a live elapsed timer to the widget header for the running feed (or sleep), rendered as a big 20sp system Chronometer via AndroidRemoteViews so it ticks natively without app wakeups. Widget state now carries running_feed_started_at, running_feed_paused_at and running_feed_paused_ms; paused feeds show a frozen elapsed time. Verified on emulator that the timer counts 00:02 -> 00:06 while a feed runs, shows the running kind label, disappears when stopped, and also shows Sleep time while sleeping. Core tests pass (165 + 32 + 15), Kotlin compile and debug APK build pass.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added a device-local Feeding method setting (Breastfeeding default, Bottle, Solids) persisted in device_settings and exposed through the web UI in all six locales. The Android home-screen widget now renders Left/Right feed buttons for breastfeeding or a single Bottle/Solids button, starts a local feed draft on tap, paints the active button gold (and blocks the other side), and stops the feed on a second tap while authoring the finished session event. Added the Solids widget action and icon, migrated the schema, and fixed Glance redraws during an open session by bumping observable Preferences state. Verified with core/app tests, fmt, clippy, web typecheck/tests/build, debug APK build, browser preview, and emulator screenshots/state/sqlite checks.
<!-- SECTION:FINAL_SUMMARY:END -->
