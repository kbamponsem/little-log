---
id: LL-16
title: Redesign Trends charts with range switching
status: Done
assignee:
  - '@kwabenaamponsem'
created_date: '2026-12-05T13:41:11Z'
updated_date: '2026-12-05T14:04:35Z'
labels: []
dependencies: []
ordinal: 17000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The Trends tab still uses the original three flat bar strips, which show a fixed seven-day window and no axes, tooltips or way to step back to longer-term patterns. Give it a chart treatment inspired by shadcn/ui charts (subtle gridlines, axis labels, hover/press tooltip, rounded bars and smooth lines) and let the caregiver switch between week, month, 3-month and year views and between bar and line views, so the same trends can be read at different scales. The charts must follow the device's light or dark theme.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Trends charts render shadcn-inspired bar and line views with gridlines, axis labels, rounded bars, a smooth line/area and a tooltip
- [x] #2 A chart-type switch toggles between bars and line, and a range switch offers week, month, 3 months and year
- [x] #3 All range-backed cards (feeds, sleep, diapers, feed gap, poop colours) respect the selected range
- [x] #4 The selected range and chart type survive store updates and the charts resize cleanly
- [x] #5 Chart colours, gridlines, tooltip and shadows follow the system light and dark themes
- [x] #6 npm run typecheck and npm run build pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Replace the bar-strip widget with an ll-chart card: title/subtitle header, muted gridlines, y/x axes, adaptive label density, hover/tap tooltip and resize handling.
2. Support bar and line series in the same component: rounded bars or a smooth line with an area gradient and optional point dots.
3. Add a range model to ll-trends (week, month, 3 months, year) using moment, with daily/weekly/monthly buckets normalised per day.
4. Add range and chart-type switches and make the feed-gap and poop-colour cards use the selected range.
5. Theme series, grid, axes, tooltip and focus through the design tokens, adding a theme-specific tooltip shadow.
6. Verify with typecheck/build and browser/emulator passes across widths and system light/dark themes.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Verified on the emulator: bar and line modes, all four ranges, pointer tooltip with guide/focus, and live theme changes. Verified in desktop Chrome at tablet/desktop width in light and dark themes.

Range/card check in the browser: switching week to year changed the summary, the feed gap (5h 14m to 5h 13m) and the poop chips (Mustard ×10 to ×48, Yellow ×8 to ×36).
Persistence check: after selecting year + bars and calling store.notify(), both stayed selected and ll-chart configs remained type=bar.
Resize check: at 411px the chart viewBox was 0 0 346 172 in one column; at 900px it redrew to 0 0 315 172 and the grid became two 349px columns.
Theme check: CDP prefers-color-scheme light/dark changed body, line, grid and tooltip colours; tooltip shadow switched from 0 12px 30px rgba(0,0,0,.16) to 0 16px 38px rgba(0,0,0,.42).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Reworked the Trends charts into a shadcn-inspired ll-chart component that renders either rounded bars or a smooth line with an area gradient, shared gridlines, axes, adaptive labels and a pointer/tap tooltip. Added a Week/Month/3 months/Year range switch and a Bars/Line switch; the feed gap, poop colours and metric charts all follow the selected range, and the selection survives store updates. Moved chart series, grid, axis, tooltip and focus colours onto the design tokens and added a theme-specific tooltip shadow so the charts follow both explicit and system light/dark themes. Verified with npm run typecheck and npm run build, plus browser and emulator passes across phone/tablet widths, both chart types, all ranges and both themes.
<!-- SECTION:FINAL_SUMMARY:END -->
