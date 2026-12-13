import { describe, expect, it } from "vitest";
import type { Entry } from "../src/data/model";
import { nursingMinutesIn, overlapMs, overlaps, sleepMsIn } from "../src/data/day-totals";

const DAY = 86_400_000;
const at = (hours: number, minutes: number) => hours * 3_600_000 + minutes * 60_000;

function entry(overrides: Partial<Entry>): Entry {
  return {
    id: "entry",
    baby_id: "baby",
    kind: "sleep",
    occurred_at: 0,
    ended_at: null,
    deleted: 0,
    ...overrides,
  } as unknown as Entry;
}

describe("overlapMs", () => {
  it("counts only the part inside the window", () => {
    expect(overlapMs(0, 100, 0, 100)).toBe(100);
    expect(overlapMs(-50, 50, 0, 100)).toBe(50);
    expect(overlapMs(50, 150, 0, 100)).toBe(50);
    expect(overlapMs(-50, 150, 0, 100)).toBe(100);
    expect(overlapMs(200, 300, 0, 100)).toBe(0);
  });

  it("does not double count across adjacent windows", () => {
    expect(overlapMs(0, 100, 0, 100) + overlapMs(0, 100, 100, 200)).toBe(100);
  });

  it("detects whether an interval intersects a window", () => {
    expect(overlaps(90, 110, 0, 100)).toBe(true);
    expect(overlaps(0, 100, 100, 200)).toBe(false);
  });
});

describe("sleepMsIn", () => {
  const previousDay = { start: 0, end: DAY };
  const nextDay = { start: DAY, end: 2 * DAY };
  const crossing = entry({
    occurred_at: at(23, 51),
    ended_at: DAY + at(3, 3),
  });

  it("splits a sleep that crosses midnight without splitting the event", () => {
    expect(sleepMsIn([crossing], previousDay.start, previousDay.end, 0)).toBe(at(0, 9));
    expect(sleepMsIn([crossing], nextDay.start, nextDay.end, 0)).toBe(at(3, 3));
  });

  it("keeps the whole total when the two days are added", () => {
    const total =
      sleepMsIn([crossing], previousDay.start, previousDay.end, 0) +
      sleepMsIn([crossing], nextDay.start, nextDay.end, 0);
    expect(total).toBe(at(3, 12));
  });

  it("includes the post-midnight part of a sleep that started yesterday", () => {
    const statsStart = nextDay.start;
    const statsEnd = nextDay.end;
    expect(sleepMsIn([crossing], statsStart, statsEnd, statsStart)).toBe(at(3, 3));
  });

  it("uses now for a sleep that is still running", () => {
    const running = entry({ occurred_at: at(23, 51), ended_at: null });
    expect(sleepMsIn([running], previousDay.start, previousDay.end, DAY)).toBe(at(0, 9));
    expect(sleepMsIn([running], nextDay.start, nextDay.end, DAY + at(1, 0))).toBe(at(1, 0));
  });

  it("ignores a deleted sleep", () => {
    expect(
      sleepMsIn([{ ...crossing, deleted: 1 }], previousDay.start, previousDay.end, 0),
    ).toBe(0);
  });
});

describe("nursingMinutesIn", () => {
  const previousDay = { start: 0, end: DAY };
  const nextDay = { start: DAY, end: 2 * DAY };
  const loggedMinutes = entry({
    kind: "feed",
    feed_kind: "breast_left",
    occurred_at: at(23, 51),
    amount: 192,
    amount_unit: "min",
  });
  const timed = entry({
    kind: "feed",
    feed_kind: "breast_right",
    occurred_at: at(23, 51),
    ended_at: DAY + at(3, 3),
  });

  it("splits a feed logged in minutes across midnight", () => {
    expect(nursingMinutesIn(loggedMinutes, previousDay.start, previousDay.end, 0)).toBe(9);
    expect(nursingMinutesIn(loggedMinutes, nextDay.start, nextDay.end, 0)).toBe(183);
  });

  it("splits a timed feed the same way", () => {
    expect(nursingMinutesIn(timed, previousDay.start, previousDay.end, 0)).toBe(9);
    expect(nursingMinutesIn(timed, nextDay.start, nextDay.end, 0)).toBe(183);
  });

  it("keeps the total at the logged length", () => {
    expect(
      nursingMinutesIn(loggedMinutes, previousDay.start, previousDay.end, 0) +
        nursingMinutesIn(loggedMinutes, nextDay.start, nextDay.end, 0),
    ).toBe(192);
  });

  it("uses now for a running feed", () => {
    const running = entry({
      kind: "feed",
      feed_kind: "breast_left",
      occurred_at: at(23, 51),
      amount: null,
      amount_unit: null,
    });
    expect(
      nursingMinutesIn(running, nextDay.start, nextDay.end, DAY + at(1, 0)),
    ).toBe(60);
  });

  it("leaves bottles with no nursing duration", () => {
    const bottle = entry({
      kind: "feed",
      feed_kind: "bottle",
      occurred_at: at(23, 51),
      amount: 120,
      amount_unit: "ml",
    });
    expect(nursingMinutesIn(bottle, previousDay.start, previousDay.end, 0)).toBe(0);
    expect(nursingMinutesIn(bottle, nextDay.start, nextDay.end, 0)).toBe(0);
  });
});
