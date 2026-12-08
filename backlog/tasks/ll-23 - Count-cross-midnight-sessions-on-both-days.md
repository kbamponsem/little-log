---
id: LL-23
title: Count cross-midnight sessions on both days
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-08T10:35:59Z'
updated_date: '2026-12-08T10:39:22Z'
labels:
  - web
  - stats
dependencies: []
references:
  - web/src/data/store.ts
  - web/src/components/screens/ll-trends.ts
  - web/src/format.ts
type: bug
ordinal: 23000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Daily totals attribute a full sleep or nursing session to the day it started. A sleep from 23:51 to 03:03 adds its whole duration to the previous day and nothing to the current one, so Today looks like data is missing. Keep the event as one record, but make each day's duration the overlap of the session with that day. Counts and event rows stay on the start day, so nothing is split in the log or History.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A sleep from 23:51 to 03:03 contributes its pre-midnight part to the start day and its post-midnight part to the next day in Today and Trends
- [x] #2 A timed nursing feed, or one logged in minutes, splits the same way; bottle millilitres and all counts stay on the start day
- [x] #3 The event remains one row in History and one event in the log, with its full duration when opened
- [x] #4 Trends sleep and nursing totals and averages use clipped durations, so no day counts more than the real time and the range total is not doubled
- [x] #5 Unit tests cover the overlap, sleep and nursing helpers; web typecheck and build pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a pure day-totals module: overlap in a window, sleep milliseconds in a day, and nursing minutes in a day. Add Vitest for it.
2. Use sleep-in-day for Today's slept stat and the Trends sleep metric; use nursing-in-day for the feed amount chart. Keep start-day filters for counts, bottles and event rows.
3. Verify the 23:51-03:03 case with unit tests and a preview/browser check, then run typecheck and build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented overlap attribution in `web/src/data/day-totals.ts`:
- `overlapMs` clips an interval to a day or chart bucket.
- `sleepMsIn` sums every sleep that intersects the window, including one that started yesterday; a running sleep ends at `now`.
- `nursingMinutesIn` clips a breast feed by its logged minutes (start + minutes) or its start/end, so a 23:51 -> 03:03 feed splits 9m / 183m. Bottles return zero duration.

`store.stats` now computes Today's slept total with `sleepMsIn` over the whole entry list, so a sleep that began before midnight contributes its post-midnight part. Feed/diaper counts are still filtered by `occurred_at` and stay on the start day. `ll-trends.ts` marks the sleep metric as overlapping, clips sleep per bucket, and uses `nursingMinutesIn` inside the feed amount chart; bottle millilitres and count metrics keep the start-day filter. Event rows, History and `format.ts` durations are unchanged.

Added Vitest (`npm test`) and 13 tests covering overlap boundaries, the 23:51 -> 03:03 sleep (9m / 183m), a running sleep, deleted rows, logged-minute and timed feeds, running feeds, bottle exclusion, and the no-double-count total.

Browser preview with a temporary cross-midnight fixture: Today showed 3h 53m slept (3h03 from the crossing sleep plus 50m already today); per-day chart values were sleep Mon 0.15h / Tue 3.88h and nursing Mon 0.15h / Tue 3.25h; feeds/diapers stayed Mon 0 / Tue 1. The fixture was reverted. Typecheck and production build pass. Changes are uncommitted on `feature/cross-midnight-totals`; no version bump or release.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Daily totals now use the part of a session that falls inside each day. A 23:51 -> 03:03 sleep contributes 9 minutes to the start day and 3h03 to the next, in both Today's slept stat and the Trends sleep chart. Nursing time splits the same way whether it is timed or logged in minutes; bottle millilitres, feed/diaper counts and event rows stay on the start day. The event remains one record in the log and History, and its detail still shows the full duration.

Added a pure `day-totals` module and 13 Vitest tests, then verified Today and Trends in the browser preview: Today showed 3h53m (3h03 + an existing 50m nap), sleep was 0.15h / 3.88h per day, nursing 0.15h / 3.25h, and counts stayed start-day. Typecheck and production build pass. The changes are uncommitted on `feature/cross-midnight-totals`; no version bump or release.
<!-- SECTION:FINAL_SUMMARY:END -->
