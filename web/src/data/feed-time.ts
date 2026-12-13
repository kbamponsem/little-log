import type { Entry } from "./model";

/** Feed length so far, excluding paused time (a paused feed stops at `paused_at`). */
export function elapsedMs(entry: Entry, now: number = Date.now()): number {
  const end = entry.ended_at ?? entry.paused_at ?? now;
  return Math.max(0, end - entry.occurred_at - entry.paused_ms);
}

/** True while a feed is running but its clock is stopped. */
export function isFeedPaused(entry: Entry): boolean {
  return entry.kind === "feed" && entry.ended_at === null && entry.paused_at !== null;
}
