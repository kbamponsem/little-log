import moment from "moment";
import {
  AMOUNTS,
  CONSISTENCIES,
  DIAPER_TYPES,
  FEED_KINDS,
  PEE_SHADES,
  POOP_COLORS,
  MOODS,
  SLEEP_LOCATIONS,
  WAKE_MOODS,
  labelOf,
} from "./data/model";
import type { Entry } from "./data/model";
import { elapsedMs, isFeedPaused } from "./data/feed-time";
import { t } from "./i18n";

export { elapsedMs, isFeedPaused } from "./data/feed-time";

/** Escape text for use in generated HTML. */
export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"]/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&quot;",
  );
}

/** 3:42 PM — the locale's short time format. */
export function hm(time: number): string {
  return moment(time).format("LT");
}

/** "14:05" for <input type="time"> values. */
export function tv(time: number): string {
  return moment(time).format("HH:mm");
}

/** Today's date at the given HH:MM (ms). */
export function setT(base: number, value: string): number {
  const [hours, minutes] = (value || "0:0").split(":");
  return moment(base)
    .hours(Number(hours))
    .minutes(Number(minutes))
    .seconds(0)
    .milliseconds(0)
    .valueOf();
}

/** 1h 20m */
export function dur(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60000));
  return t("format.duration", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** 0:03:07 — a running clock, hours included so minutes and seconds read apart. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** just now / 12 min ago / 1h 20m ago */
export function ago(time: number): string {
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return t("format.agoJustNow");
  if (minutes < 60) return t("format.agoMinutes", { count: minutes });
  return t("format.agoHours", {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
  });
}

export function isToday(time: number): boolean {
  return moment(time).isSame(moment(), "day");
}

/** Local midnight for the day containing `date`. */
export function dayStart(date: Date): number {
  return moment(date).startOf("day").valueOf();
}

/** "9 days old" / "3 weeks old" / "4 months old", or "Not yet born". */
export function ageStr(birthday: string): string {
  const parsed = moment(birthday, "YYYY-MM-DD", true);
  const born = parsed.isValid() ? parsed : moment(birthday);
  const days = moment().startOf("day").diff(born.startOf("day"), "days");
  if (days < 0) return t("common.notYetBorn");
  if (days < 14) return days === 1 ? t("age.day") : t("age.days", { count: days });
  if (days < 84) return t("age.weeks", { count: Math.floor(days / 7) });
  return t("age.months", { count: Math.floor(days / 30.4) });
}

/** Nothing is ever logged in the future — clamp clock-skewed picks to now. */
export function capNow(time: number): number {
  return time > Date.now() ? Date.now() : time;
}

export function sleepMs(entry: Entry, now: number = Date.now()): number {
  return (entry.ended_at ?? now) - entry.occurred_at;
}

/* --------------------------------------------------------------- labels */

export function entryTitle(entry: Entry): string {
  if (entry.kind === "sleep") {
    return t("format.slept", { duration: dur(sleepMs(entry)) });
  }
  if (entry.kind === "feed") return labelOf(FEED_KINDS, entry.feed_kind);
  if (entry.kind === "mood") return labelOf(MOODS, entry.mood);
  return labelOf(DIAPER_TYPES, entry.diaper_type);
}

export function entryDetail(entry: Entry): string {
  if (entry.kind === "sleep") {
    const extras = [labelOf(SLEEP_LOCATIONS, entry.sleep_location), labelOf(WAKE_MOODS, entry.wake_mood)]
      .filter(Boolean)
      .join(" · ");
    const times = t("format.range", {
      start: hm(entry.occurred_at),
      end: entry.ended_at ? hm(entry.ended_at) : t("common.now"),
    });
    return extras ? `${times} · ${extras}` : times;
  }
  if (entry.kind === "feed") {
    if (entry.amount) return `${entry.amount} ${entry.amount_unit}`;
    if (entry.ended_at && entry.ended_at > entry.occurred_at) {
      return dur(elapsedMs(entry));
    }
    if (isFeedPaused(entry)) return t("format.feedingPaused");
    return entry.ended_at ? "" : t("format.feedingNow");
  }
  if (entry.kind === "mood") return "";
  const parts: string[] = [];
  if (entry.diaper_type !== "poop") {
    const pee = [labelOf(PEE_SHADES, entry.pee_shade), labelOf(AMOUNTS, entry.pee_amount)]
      .filter(Boolean)
      .join(" · ");
    if (pee) parts.push(t("format.pee", { detail: pee }));
  }
  if (entry.diaper_type !== "pee") {
    const poop = [
      labelOf(POOP_COLORS, entry.poop_color),
      labelOf(CONSISTENCIES, entry.consistency),
      labelOf(AMOUNTS, entry.poop_amount),
    ]
      .filter(Boolean)
      .join(", ");
    if (poop) parts.push(t("format.poop", { detail: poop }));
  }
  return parts.join(" · ");
}

/** CSV "what" column — mirrors little-log-core's export. */
export function entryWhat(entry: Entry): string {
  if (entry.kind === "sleep") return t("entry.sleep");
  if (entry.kind === "feed") return labelOf(FEED_KINDS, entry.feed_kind);
  if (entry.kind === "mood") return labelOf(MOODS, entry.mood);
  return labelOf(DIAPER_TYPES, entry.diaper_type);
}

/** CSV "details" column — duration for sleep, amount/attributes otherwise. */
export function entryCsvDetails(entry: Entry): string {
  if (entry.kind === "sleep") return dur(sleepMs(entry));
  if (entry.kind === "feed") {
    if (entry.amount) return `${entry.amount} ${entry.amount_unit}`;
    return entry.ended_at && entry.ended_at > entry.occurred_at ? dur(elapsedMs(entry)) : "";
  }
  return entryDetail(entry);
}
