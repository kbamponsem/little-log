---
id: LL-9
title: Remove a peer device from Settings
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-11-27T09:16:19Z'
updated_date: '2026-12-07T14:20:49Z'
labels: []
dependencies: []
references:
  - crates/core/src/repo.rs
  - crates/sync/src/protocol.rs
  - web/src/components/screens/ll-settings.ts
ordinal: 9000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Settings lists known peers with sync state but offers no way to remove one. The peers table stores one row per (topic, addr), and both an invite and any inbound connection re-learn an address through save_peer, so deleting a row alone would come back on the next round. Households need a real forget action: stop dialing that device, keep all log history, and do not silently accept it again until it is re-invited.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Each peer row in Settings has a Remove action that asks for confirmation and names the device
- [x] #2 Removing a device deletes every stored address that belongs to it, not just the row that was tapped
- [x] #3 A removed device is not re-added by an inbound sync round or by retrying an old invite
- [x] #4 Removal deletes no entries and changes no other device data
- [x] #5 Tests cover deleting peer rows, deleting multiple addresses for one device, and a round that would otherwise re-learn a removed address
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a forgotten_devices table (schema v15) with repo methods to remove peer rows, forget/re-allow a device, and drop stale join decisions.
2. Group stored tickets by device key in little-log-sync and add a forget helper that deletes every address for one device and blocks it.
3. Guard JoinRequest handling: a forgotten device cannot save its address or receive the key; accepting its request re-allows it.
4. Expose a remove_peer Tauri command, then wire it through the web storage adapter and repository.
5. Settings: add a Remove action per peer row with an inline confirmation that names the device.
6. Tests: repo deletion, multi-address removal, and an inbound ask that would otherwise re-learn a removed address. Run cargo tests and the web typecheck.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Schema v15 adds forgotten_devices (local only). forget_peer groups known tickets by their endpoint key, deletes every address for that device, and records the device under the hex id used by JoinRequest. serve_round refuses to learn a forgotten device or hand it the key; accepting its join request clears the marker, so acceptance is the re-invite. Settings adds a Remove action with an inline confirmation that names the device. Verified with cargo test --workspace, cargo check for the app crate, web typecheck/build, and a Chrome DOM run with mocked IPC (first tap only arms 'Remove ab12cd34…ab12?', second tap invokes remove_peer and shows the toast). Removed-device revocation of events already shared is still LL-4; this stops dialing and silent re-learning only.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Settings now has a Remove action on each known peer. It asks for a second, named confirmation, then forgets every stored ticket for that device across all children and records the device locally. A removed device can still ask to join with an old invite, but the host records the request without learning its address or sending the key; accepting that request is the deliberate re-invite. History and entries are untouched. Tests cover peer-row deletion, multiple addresses per device, forgotten-state persistence, and an inbound ask that would otherwise re-learn a removed device. Verified with cargo test --workspace, cargo check for the app crate, web typecheck/build, and a mocked-IPC Chrome run of the confirmation flow.
<!-- SECTION:FINAL_SUMMARY:END -->
