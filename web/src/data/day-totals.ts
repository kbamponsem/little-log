import type { Entry } from "./model";

/**
 * The part of `[start, end)` that lies inside `[windowStart, windowEnd)`.
 *
 * Daily totals use this instead of clipping an event by its start date. The
 * event stays one record; only the aggregate is split across the days it
 * actually spans.
 */
export function overlapMs(
  start: number,
  end: number,
  windowStart: number,
  windowEnd: number,
): number {
  return Math.max(0, Math.min(end, windowEnd) - Math.max(start, windowStart));
}

/** Whether an entry's interval intersects a day or chart bucket. */
export function overlaps(
  start: number,
  end: number,
  windowStart: number,
  windowEnd: number,
): boolean {
  return start < windowEnd && end > windowStart;
}

/** Sleep milliseconds inside a day or chart bucket. A running sleep ends now. */
export function sleepMsIn(
  entries: readonly Entry[],
  windowStart: number,
  windowEnd: number,
  now: number,
): number {
  return entries
    .filter((entry) => entry.kind === "sleep" && !entry.deleted)
    .reduce(
      (total, entry) =>
        total + overlapMs(entry.occurred_at, entry.ended_at ?? now, windowStart, windowEnd),
      0,
    );
}

/**
 * Nursing minutes inside a day or chart bucket, for one breast feed.
 *
 * A breast feed stores its length in `amount` minutes, with `occurred_at` as
 * the start. Older rows may only have a start/end pair; a running feed ends at
 * `now`. Both forms can cross midnight, so the minutes are clipped to the
 * bucket. Bottles have no duration and return zero here.
 */
export function nursingMinutesIn(
  entry: Entry,
  windowStart: number,
  windowEnd: number,
  now: number,
): number {
  if (entry.kind !== "feed") return 0;
  if (entry.feed_kind !== "breast_left" && entry.feed_kind !== "breast_right") return 0;

  const end =
    entry.amount != null && entry.amount_unit === "min"
      ? entry.occurred_at + entry.amount * 60_000
      : entry.ended_at ?? now;
  return overlapMs(entry.occurred_at, end, windowStart, windowEnd) / 60_000;
}
