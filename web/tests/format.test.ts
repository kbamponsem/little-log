import { describe, expect, it } from "vitest";
import { elapsedMs, isFeedPaused } from "../src/data/feed-time";
import type { Entry } from "../src/data/model";

function feed(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "feed",
    baby_id: "baby",
    kind: "feed",
    occurred_at: 1_000,
    ended_at: null,
    paused_at: null,
    paused_ms: 0,
    feed_kind: "breast_left",
    deleted: 0,
    ...overrides,
  } as Entry;
}

describe("elapsedMs", () => {
  it("counts from the start while a feed runs", () => {
    expect(elapsedMs(feed(), 61_000)).toBe(60_000);
  });

  it("stops at the pause instant and subtracts completed pauses", () => {
    const paused = feed({ paused_at: 31_000, paused_ms: 10_000 });
    expect(isFeedPaused(paused)).toBe(true);
    expect(elapsedMs(paused, 99_000)).toBe(20_000);
  });

  it("uses the end time for a finished feed", () => {
    const stopped = feed({ ended_at: 61_000, paused_ms: 10_000 });
    expect(isFeedPaused(stopped)).toBe(false);
    expect(elapsedMs(stopped, 999_000)).toBe(50_000);
  });

  it("never goes below zero", () => {
    expect(elapsedMs(feed({ paused_ms: 5_000 }), 2_000)).toBe(0);
  });
});
