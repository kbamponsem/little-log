---
id: LL-18
title: Polish the History timeline and day controls
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-05T14:10:01Z'
updated_date: '2026-12-05T14:21:11Z'
labels: []
dependencies: []
ordinal: 18000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The History tab still uses the original day-by-day layout: oversized round day buttons, six large filter pills that wrap onto two rows, and a flat stack of identical cards. The date context is thin, and the Photos filter ignores the selected day, showing every photo in the log. Give the screen a modern pass: tighter day navigation with relative dates and a jump back to today, a single scrollable filter row, a grouped timeline card with coloured kind badges and clear hierarchy, a selected-day photo gallery, and deliberate empty states.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Day navigation shows Today, Yesterday or a short date plus the day's entry count, with a visible jump-back-to-today action when off today
- [x] #2 Filters fit in one horizontally scrollable row on phones and keep a clear selected state
- [x] #3 Entries render in one timeline card with coloured kind badges, muted tabular times, hairline separators and press/hover feedback
- [x] #4 The Photos filter shows only photos from the selected day, labelled with their time
- [x] #5 Empty states match the active filter and are styled as a deliberate empty panel
- [x] #6 Browser checks pass at phone and tablet widths in light and dark themes, and npm run typecheck plus npm run build pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Tighten the day header: add a History header with a Today jump action, and rebuild ll-day-nav around compact round buttons, a relative day label and a muted full-date/entry-count subtitle.
2. Make the filter chips a single horizontally scrollable row on phones, with compact pill sizing and the existing ink fill for the selected filter.
3. Restyle the log as one timeline card: coloured kind badges, muted tabular times, hairline separators, a clearer title/detail hierarchy and subtle hover/press feedback.
4. Limit the photo gallery to the selected day, show the photo time instead of the date, and use the same soft card treatment.
5. Add filter-aware empty panels for the log and gallery.
6. Verify in the browser at phone and tablet widths in light/dark themes, then run typecheck and build.

7. Keep the day control as one compact, centred unit so the arrows sit beside the date instead of at the far screen edges.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Day context now reads Today / Yesterday / short date, with the full date and entry count underneath; off-today shows a Today jump button. The day controls are one compact, centred group (arrows sit beside the label) rather than arrows pinned to the screen edges.
The filter row is a single edge-to-edge horizontal scroller on phones. Its scroll position survives both a filter change and a store repaint (verified scrollLeft 80 -> 80 -> 80).
Photos now come from the selected day and are labelled with the time (verified two photos at 10:00 AM and 7:00 AM).
Filter-aware empty panels verified for No mood and No photos this day.
Browser checks: 431px phone in light and dark, and a 900px tablet layout via CDP. Typecheck and build pass.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Gave History a modern UI pass. The day header is now a compact, centred control showing Today/Yesterday or the date with the full date and entry count, plus a Today jump when browsing back. Filters are one horizontal scroll row that keeps its position across repaints. Entries sit in a single timeline card with coloured kind badges, muted tabular times, hairline separators and press/hover feedback. The Photos filter is limited to the selected day and labelled by time, and both the timeline and gallery have filter-aware empty panels. Verified in the browser at phone and tablet widths in light and dark themes; typecheck and build pass.
<!-- SECTION:FINAL_SUMMARY:END -->
