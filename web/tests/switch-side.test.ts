import { afterEach, describe, expect, it, vi } from "vitest";
import { elapsedMs, finishFeed, oppositeBreastSide } from "../src/data/feed-time";
import type { Entry } from "../src/data/model";
import type { Repository } from "../src/data/repository";
import { AppStore } from "../src/data/store";

// The store imports the browser i18n setup, which touches `document` at load.
vi.mock("../src/i18n", () => ({
  t: (key: string) => key,
  onLanguageChange: () => () => {},
}));

function feed(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "feed-1",
    baby_id: "baby-1",
    kind: "feed",
    occurred_at: 10_000,
    ended_at: null,
    paused_at: null,
    paused_ms: 0,
    feed_kind: "breast_left",
    amount: null,
    amount_unit: null,
    diaper_type: null,
    pee_shade: null,
    pee_amount: null,
    poop_color: null,
    consistency: null,
    poop_amount: null,
    sleep_location: null,
    wake_mood: null,
    mood: null,
    note: null,
    photo: null,
    caregiver_id: "caregiver-1",
    created_at: 10_000,
    updated_at: 10_000,
    deleted: 0,
    ...overrides,
  };
}

function storeWith(entries: Entry[]) {
  const saved: Entry[] = [];
  const repo = {
    saveEntry: async (entry: Entry) => {
      saved.push(entry);
      return entry;
    },
  } as unknown as Repository;
  const store = new AppStore(repo);
  store.entries = entries;
  return { store, saved };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("oppositeBreastSide", () => {
  it("only flips the two breast sides", () => {
    expect(oppositeBreastSide("breast_left")).toBe("breast_right");
    expect(oppositeBreastSide("breast_right")).toBe("breast_left");
    expect(oppositeBreastSide("bottle")).toBeNull();
    expect(oppositeBreastSide("solids")).toBeNull();
    expect(oppositeBreastSide(null)).toBeNull();
  });
});

describe("finishFeed", () => {
  it("folds an open pause into the excluded pause time", () => {
    const paused = feed({ paused_at: 25_000, paused_ms: 5_000 });
    const stopped = finishFeed(paused, 40_000);
    expect(stopped.ended_at).toBe(40_000);
    expect(stopped.paused_at).toBeNull();
    expect(stopped.paused_ms).toBe(20_000);
    expect(elapsedMs(stopped)).toBe(10_000);
  });
});

describe("AppStore.switchFeedSide", () => {
  it("closes the current half and starts the other side at the same instant", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(40_000);
    const live = feed({
      note: "Left first",
      occurred_at: 10_000,
    });
    const { store, saved } = storeWith([live]);

    const started = await store.switchFeedSide();

    expect(started).not.toBeNull();
    expect(started!.id).not.toBe(live.id);
    expect(saved).toHaveLength(2);

    const first = saved[0];
    expect(first.id).toBe(live.id);
    expect(first.ended_at).toBe(40_000);
    expect(first.feed_kind).toBe("breast_left");
    expect(elapsedMs(first)).toBe(30_000);

    const second = saved[1];
    expect(second.id).toBe(started!.id);
    expect(second.feed_kind).toBe("breast_right");
    expect(second.occurred_at).toBe(first.ended_at);
    expect(second.ended_at).toBeNull();
    expect(second.note).toBeNull();
    expect(second.caregiver_id).toBe("caregiver-1");
    expect(store.runningFeed()?.id).toBe(second.id);
    expect(store.entries).toHaveLength(2);
  });

  it("keeps each half's duration when switching back", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(40_000);
    const { store, saved } = storeWith([feed({ occurred_at: 10_000 })]);

    const right = await store.switchFeedSide();
    vi.setSystemTime(70_000);
    const left = await store.switchFeedSide();

    expect(right).not.toBeNull();
    expect(left).not.toBeNull();
    expect(left!.feed_kind).toBe("breast_left");
    expect(store.runningFeed()?.id).toBe(left!.id);
    expect(saved.map((entry) => entry.id)).toEqual([
      "feed-1",
      right!.id,
      right!.id,
      left!.id,
    ]);
    expect(elapsedMs(saved[0])).toBe(30_000);
    expect(elapsedMs(saved[2])).toBe(30_000);
    expect(saved[2].ended_at).toBe(saved[3].occurred_at);
    expect(store.entries).toHaveLength(3);
  });

  it("refuses paused feeds and kinds without a side", async () => {
    const paused = storeWith([feed({ paused_at: 20_000 })]);
    expect(await paused.store.switchFeedSide()).toBeNull();
    expect(paused.saved).toEqual([]);

    const bottle = storeWith([feed({ feed_kind: "bottle" })]);
    expect(await bottle.store.switchFeedSide()).toBeNull();
    expect(bottle.saved).toEqual([]);

    const solids = storeWith([feed({ feed_kind: "solids" })]);
    expect(await solids.store.switchFeedSide()).toBeNull();
    expect(solids.saved).toEqual([]);
  });

  it("clamps a same-millisecond switch so the halves never overlap", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const { store, saved } = storeWith([feed({ occurred_at: 10_000 })]);

    const started = await store.switchFeedSide();

    expect(started!.occurred_at).toBe(10_001);
    expect(saved[0].ended_at).toBe(10_001);
  });
});
