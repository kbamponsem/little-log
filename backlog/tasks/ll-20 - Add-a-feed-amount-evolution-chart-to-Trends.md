---
id: LL-20
title: Add a feed amount evolution chart to Trends
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-06T20:23:26Z'
updated_date: '2026-12-06T20:38:59Z'
labels: []
dependencies: []
ordinal: 20000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Caregivers want to see whether the baby is eating or drinking more as they grow. Trends currently charts feed counts, sleep and diapers, but not how much milk the baby takes in. Bottle feeds record millilitres and breast feeds record minutes, so the new "Feed amount" card offers a Bottle/Nursing toggle and charts one measure at a time instead of mixing the two units. The user also asked for the gap between the Trends cards to be tightened.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Trends shows a Feed amount card that plots daily bottle volume (ml) or nursing time (min) for the selected range
- [x] #2 A Bottle/Nursing toggle switches the measure when both have data in the range, and the choice survives range, chart-type and store updates
- [x] #3 Nursing minutes come from logged minutes or a timed breast-feed session; bottle volume sums millilitres
- [x] #4 The card follows the bars/line switch, tooltip, light/dark theme and resizes cleanly at phone and tablet widths
- [x] #5 The vertical gap between Trends cards is reduced
- [x] #6 npm --prefix web run typecheck and npm --prefix web run build pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a small typed header toggle to ll-chart that emits the chosen id and leaves the chart single-series.
2. Add a Feed amount card to Trends that sums bottle millilitres and nursing minutes per bucket, normalised per day for longer ranges.
3. Keep the selected measure on the Trends screen, show the Bottle/Nursing toggle only when both measures have data in the range, and fall back to the available measure otherwise.
4. Tighten the card gap and verify typecheck/build plus browser passes for both measures, toggling, tooltip, themes and narrow widths.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Added a ChartToggle header switch to ll-chart; it emits ll-toggle and the parent keeps the active measure, so the chart stays single-series. Trends now shows a Feed amount card that sums bottle ml and breast-feed minutes per bucket (minutes come from the logged amount, or a timed session) and normalises multi-day buckets per day. The Bottle/Nursing toggle appears only when both measures have data in the selected range; otherwise the available measure is charted. Reduced the Trends card gap to 8px and removed the card bottom margin inside the grid so spacing is no longer doubled. Verified with npm typecheck/build and browser checks at 5173: Bottle and Nursing toggles, persistence across week/year, bars/line and a store notify, tooltip, nursing-only and empty states, light/dark themes, and a simulated 390px card width. Temporary preview pages were removed.

Follow-up: the Feed amount chart now labels the y-axis unit above the top tick (min for Nursing, ml for Bottle), with the plot height extended so the drawing area does not shrink. Verified in the browser on the 3-month Nursing and Bottle views.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added a "Feed amount" card to Trends with a Bottle/Nursing switch. Bottle charts daily millilitres; Nursing charts daily minutes, taken from the logged minutes or a timed breast-feed session. The switch only appears when both measures have data in the selected range, and the chosen measure survives range, chart-type and store updates. Also added a small typed header toggle to ll-chart (emits ll-toggle, stays single-series) and tightened the Trends card spacing from a doubled 28px to 8px. Verified with npm typecheck/build and browser passes for both measures, toggling, tooltip, week/year, bars/line, store updates, light/dark, nursing-only and empty states, and a 390px-wide layout. Bottle feeds logged with the live timer carry no ml amount, so they do not contribute to volume; that is existing data-model behaviour.

The y-axis also labels its unit (min for nursing, ml for bottle) so the plotted scale is unambiguous.
<!-- SECTION:FINAL_SUMMARY:END -->
