import type { Entry, FeedKind } from "./model";

/** Feed length so far, excluding paused time (a paused feed stops at `paused_at`). */
export function elapsedMs(entry: Entry, now: number = Date.now()): number {
  const end = entry.ended_at ?? entry.paused_at ?? now;
  return Math.max(0, end - entry.occurred_at - entry.paused_ms);
}

/** True while a feed is running but its clock is stopped. */
export function isFeedPaused(entry: Entry): boolean {
  return entry.kind === "feed" && entry.ended_at === null && entry.paused_at !== null;
}

/** The opposite breast side, or null when a feed kind has no side to switch. */
export function oppositeBreastSide(kind: FeedKind | null | undefined): FeedKind | null {
  if (kind === "breast_left") return "breast_right";
  if (kind === "breast_right") return "breast_left";
  return null;
}

/**
 * End a feed at `now`, folding an open pause into `paused_ms`. `ended_at` is
 * the wall-clock stop, while the derived duration still excludes the pause.
 */
export function finishFeed(live: Entry, now: number): Entry {
  const pausedNow = live.paused_at === null ? 0 : Math.max(0, now - live.paused_at);
  return {
    ...live,
    ended_at: now,
    paused_at: null,
    paused_ms: live.paused_ms + pausedNow,
    updated_at: Date.now(),
  };
}
