---
id: LL-22
title: Document the rendezvous state machines and proof
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-07T14:27:25Z'
updated_date: '2026-12-07T14:32:10Z'
labels:
  - sync
  - android
  - docs
dependencies: []
references:
  - docs/architecture/README.md
  - app/src-tauri/src/sync/rendezvous.rs
  - app/src-tauri/gen/android/app/src/main/java/app/littlelog/sync/Rendezvous.kt
type: docs
ordinal: 22000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The rendezvous is the part of sync with the least obvious correctness argument: two processes wake independently, one may be skipped, both dial and accept, and Android may delay the alarm. The code and tests show it works, but there is no statement of the assumptions, invariants, or why the two layers converge. Write a paper proof under named assumptions, with device and schedule state machines rendered as Mermaid diagrams, and map each claim to the code and the test that exercises it.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 docs/architecture has a rendezvous proof with schedule, rendezvous-window, foreground-manager and two-device state/sequence diagrams
- [x] #2 The proof states assumptions, safety invariants, meeting and convergence lemmas, and the liveness theorem, including clock skew and exact-alarm denial
- [x] #3 Each claim maps to the implementing function and a test or checked behavior
- [x] #4 The architecture README links the proof, and the Kotlin slot test covers the enable-across-a-boundary case
- [x] #5 The existing Rust, Kotlin and web checks still pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Model the schedule, a rendezvous window, the foreground manager, and the two-device meeting as state machines.
2. State assumptions and invariants, then prove the meeting lemma, the union-after-a-round lemma, safety and eventual convergence.
3. Draw the machines and the meeting/exchange sequence with Mermaid so they render in the repo.
4. Add the enable-across-a-boundary slot case to the JVM test and update the counts.
5. Link the proof from the architecture index and verify all checks.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Added `docs/architecture/07-rendezvous-proof.md`:
- Schedule state machine (exact/inexact, boot/time/permission transitions).
- Rendezvous-window state machine (Waking, Bound, Dialing, Exchanging, Persisting, Skipped, Failed).
- Foreground-manager state machine (Listening, Running, Draining).
- Two-device meeting/exchange sequence and a convergence flowchart.
- Assumptions A1–A8, invariants I1–I6, safety lemmas S1–S3, meeting lemmas L0–L4, and the safety/liveness theorems.
- Failure table, refinement table mapping each claim to code and tests, and a "how to falsify" list.

The proof exposed the enable-across-a-boundary case: two devices can arm adjacent epoch slots if they enable on opposite sides of a boundary. They realign on the next firing. Added a 5th `RendezvousTest` case pinning that behavior. Linked the proof and a status row from `docs/architecture/README.md`.

Checks: `:app:testUniversalDebugUnitTest` 5/5 pass; the architecture link resolves.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added `docs/architecture/07-rendezvous-proof.md`: five Mermaid diagrams (schedule, rendezvous window, foreground manager, two-device sequence, convergence), assumptions A1–A8, invariants I1–I6, the union/rejected-event/idempotence safety lemmas, the slot-alignment and window-overlap meeting lemmas, and the safety and eventual-convergence theorems. The document separates unconditional safety from conditional liveness and names the operational limits (clock skew, exact-alarm denial, Doze, relay reachability, projection atomicity, the startup binding race), with a table mapping each claim to code and tests.

The proof exposed an enable-across-a-boundary case: two phones can arm adjacent epoch slots and only realign on the next firing. Added a fifth `RendezvousTest` for it, linked the proof from `docs/architecture/README.md`, and refreshed the status table. Kotlin tests are 5/5; the existing Rust, workspace and web checks remain green.
<!-- SECTION:FINAL_SUMMARY:END -->
