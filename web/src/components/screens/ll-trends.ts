import moment from "moment";
import { defineComponent, LLComponent } from "../../core/component";
import { fromHtml } from "../../core/dom";
import { ALERT_POOP_COLORS, POOP_COLORS, labelOf } from "../../data/model";
import type { Entry, PoopColor } from "../../data/model";
import { store } from "../../data/store";
import { dur, esc } from "../../format";
import { ic } from "../../icons";
import { LlChart } from "../ui/ll-chart";
import type { ChartConfig, ChartPoint, ChartToggle, ChartType } from "../ui/ll-chart";
import "./ll-trends.css";

const HOUR = 3_600_000;

/** The look-back windows offered above the charts. */
const RANGES = [
  { id: "week", label: "Week", summary: "Last 7 days" },
  { id: "month", label: "Month", summary: "Last 30 days" },
  { id: "quarter", label: "3 months", summary: "Last 13 weeks" },
  { id: "year", label: "Year", summary: "Last 12 months" },
] as const;

const TYPES = [
  { id: "bar", label: "Bars", icon: "chart-column" },
  { id: "line", label: "Line", icon: "chart-line" },
] as const;

type RangeId = (typeof RANGES)[number]["id"];

/** The two feed measures the amount chart can show. */
type FeedMeasure = "bottle" | "nursing";

/** A feed amount's display unit: millilitres, or a time that flips to hours. */
type AmountUnit = "ml" | "min" | "h";

/** From an hour a day, nursing reads better in hours than in minutes. */
const NURSING_HOUR_THRESHOLD = 60;

/** A bucket's raw total, in the measure's base unit (ml or minutes). */
interface BucketAmount {
  bucket: Bucket;
  total: number;
}

/** One bar: a day, a week or a calendar month. */
interface Bucket {
  /** Local midnight, epoch ms. */
  start: number;
  /** Exclusive end, epoch ms. */
  end: number;
  /** Days the bucket covers; the current month is counted to today. */
  days: number;
  /** Short x-axis label. */
  label: string;
  /** Full label for the tooltip. */
  title: string;
}

/** One chart's measure and presentation. */
interface Metric {
  title: string;
  icon: string;
  color: string;
  /** "feeds", "diapers" or "h". */
  unit: string;
  /** Raw units in a bucket: a count, or hours slept. */
  measure: (entries: Entry[], now: number) => number;
}

/** Seven-day, month and longer-range trends: feeds, sleep, diapers and poop. */
export class LlTrends extends LLComponent {
  private range: RangeId = "week";
  private chartType: ChartType = "line";
  private feedMeasure: FeedMeasure = "bottle";

  protected template(): string {
    return `
      <h1>Trends</h1>
      <div class="trend-toolbar">
        <p class="sub" data-slot="summary"></p>
        <div class="type-switch" data-slot="type" role="tablist" aria-label="Chart type"></div>
      </div>
      <div class="range-switch" data-slot="range" role="tablist" aria-label="Time range"></div>
      <div class="trend-cards" data-slot="cards"></div>
    `;
  }

  protected mount(): void {
    const rangeOption = RANGES.find((option) => option.id === this.range);
    const summary = this.$('[data-slot="summary"]');
    if (summary) summary.textContent = rangeOption?.summary ?? "";

    const switcher = this.$('[data-slot="range"]');
    if (switcher) {
      switcher.innerHTML = RANGES.map(
        (option) =>
          `<button class="range-tab" type="button" role="tab" aria-selected="${
            option.id === this.range
          }" data-range="${option.id}">${option.label}</button>`,
      ).join("");
    }

    const typeSwitcher = this.$('[data-slot="type"]');
    if (typeSwitcher) {
      typeSwitcher.innerHTML = TYPES.map(
        (option) =>
          `<button class="type-tab" type="button" role="tab" title="${option.label} chart" aria-label="${option.label} chart" aria-selected="${
            option.id === this.chartType
          }" data-type="${option.id}">${ic(option.icon, 16)}<span>${option.label}</span></button>`,
      ).join("");
    }

    const entries = store.entries;
    const now = Date.now();
    const buckets = bucketsFor(this.range);
    const start = buckets[0]?.start ?? now;
    const end = buckets[buckets.length - 1]?.end ?? now;

    const feedTimes = entries
      .filter((entry) => entry.kind === "feed" && entry.occurred_at >= start && entry.occurred_at < end)
      .map((entry) => entry.occurred_at)
      .sort((a, b) => a - b);
    const gap =
      feedTimes.length > 1
        ? dur((feedTimes[feedTimes.length - 1] - feedTimes[0]) / (feedTimes.length - 1))
        : null;

    const poop = new Map<PoopColor, number>();
    for (const entry of entries) {
      if (
        entry.kind === "diaper" &&
        entry.occurred_at >= start &&
        entry.occurred_at < end &&
        (entry.diaper_type === "poop" || entry.diaper_type === "both") &&
        entry.poop_color
      ) {
        poop.set(entry.poop_color, (poop.get(entry.poop_color) ?? 0) + 1);
      }
    }
    const flagged = ALERT_POOP_COLORS.some((color) => poop.has(color));

    const cards = this.$('[data-slot="cards"]');
    if (!cards) return;
    cards.replaceChildren(
      fromHtml(gapCard(gap)),
      metricChart(METRICS[0], buckets, entries, now, this.chartType),
      feedAmountChart(buckets, entries, now, this.chartType, this.feedMeasure),
      ...METRICS.slice(1).map((metric) => metricChart(metric, buckets, entries, now, this.chartType)),
      fromHtml(
        `
        <section class="card">
          <h2 class="ch">Poop colours</h2>
          <div class="chips">${poop.size ? poopChips(poop) : `<span class="note">No poop colours logged in this range.</span>`}</div>
          ${flagged ? `<p class="note">Red, black or pale stools are worth mentioning to your pediatrician.</p>` : ""}
        </section>
        `,
      ),
    );
  }

  protected subscribe(): void {
    this.watch(store);

    this.addEventListener("ll-toggle", (event) => {
      const id = (event as CustomEvent<{ id: string }>).detail.id;
      if (id !== "bottle" && id !== "nursing") return;
      if (id === this.feedMeasure) return;
      this.feedMeasure = id;
      this.render();
    });

    this.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;

      const typeButton = target.closest<HTMLElement>("[data-type]");
      const nextType = typeButton?.dataset.type;
      if (nextType && nextType !== this.chartType) {
        if (!TYPES.some((option) => option.id === nextType)) return;
        this.chartType = nextType as ChartType;
        this.render();
        return;
      }

      const rangeButton = target.closest<HTMLElement>("[data-range]");
      const nextRange = rangeButton?.dataset.range;
      if (!nextRange || nextRange === this.range) return;
      if (!RANGES.some((option) => option.id === nextRange)) return;
      this.range = nextRange as RangeId;
      this.render();
    });
  }
}

const METRICS: Metric[] = [
  {
    title: "Feeds",
    icon: "milk",
    color: "var(--feed)",
    unit: "feeds",
    measure: (entries) => entries.filter((entry) => entry.kind === "feed").length,
  },
  {
    title: "Sleep",
    icon: "moon",
    color: "var(--sleep)",
    unit: "h",
    measure: (entries, now) =>
      entries
        .filter((entry) => entry.kind === "sleep")
        .reduce((total, entry) => total + ((entry.ended_at ?? now) - entry.occurred_at), 0) / HOUR,
  },
  {
    title: "Diapers",
    icon: "droplet",
    color: "var(--diaper)",
    unit: "diapers",
    measure: (entries) => entries.filter((entry) => entry.kind === "diaper").length,
  },
];

function bucketsFor(range: RangeId): Bucket[] {
  const today = moment().startOf("day");

  if (range === "week" || range === "month") {
    const count = range === "week" ? 7 : 30;
    return Array.from({ length: count }, (_, index) => {
      const day = today.clone().subtract(count - 1 - index, "days");
      return {
        start: day.valueOf(),
        end: day.clone().add(1, "day").valueOf(),
        days: 1,
        label: range === "week" ? day.format("ddd") : day.format("D"),
        title: day.format("ddd, MMM D"),
      };
    });
  }

  if (range === "quarter") {
    // Thirteen rolling seven-day windows, the last one ending today.
    return Array.from({ length: 13 }, (_, index) => {
      const weeksAgo = 12 - index;
      const start = today.clone().subtract(weeksAgo * 7 + 6, "days");
      return {
        start: start.valueOf(),
        end: start.clone().add(7, "days").valueOf(),
        days: 7,
        label: start.format("MMM D"),
        title: `Week of ${start.format("MMM D")}`,
      };
    });
  }

  // The last twelve calendar months, the current one counted to today.
  const windowEnd = today.clone().add(1, "day");
  const thisMonth = today.clone().startOf("month");
  return Array.from({ length: 12 }, (_, index) => {
    const start = thisMonth.clone().subtract(11 - index, "months");
    const monthEnd = start.clone().add(1, "month");
    const clippedEnd = monthEnd.isAfter(windowEnd) ? windowEnd : monthEnd;
    return {
      start: start.valueOf(),
      end: monthEnd.valueOf(),
      days: Math.max(1, clippedEnd.diff(start, "days", true)),
      label: start.format("MMM"),
      title: start.format("MMMM YYYY"),
    };
  });
}

function metricChart(
  metric: Metric,
  buckets: Bucket[],
  entries: Entry[],
  now: number,
  type: ChartType,
): LlChart {
  let total = 0;
  let days = 0;

  const points = buckets.map((bucket) => {
    const bucketEntries = entries.filter(
      (entry) => entry.occurred_at >= bucket.start && entry.occurred_at < bucket.end,
    );
    const raw = metric.measure(bucketEntries, now);
    const perDay = raw / bucket.days;
    total += raw;
    days += bucket.days;
    return {
      label: bucket.label,
      title: bucket.title,
      value: perDay,
      reading: bucket.days === 1 ? totalReading(raw, metric.unit) : perDayReading(perDay, metric.unit),
      detail: bucket.days > 1 ? `${totalReading(raw, metric.unit)} total` : undefined,
    };
  });

  const average = days ? total / days : 0;
  const config: ChartConfig = {
    title: metric.title,
    icon: metric.icon,
    subtitle: averageReading(average, metric.unit),
    points,
    color: metric.color,
    type,
  };
  const element = new LlChart();
  element.configure(config);
  return element;
}

/**
 * Bottle millilitres or nursing minutes per day, one measure at a time. The
 * two units cannot share a y-axis, so the card's toggle picks which series is
 * drawn instead of plotting both against different scales.
 */
function feedAmountChart(
  buckets: Bucket[],
  entries: Entry[],
  now: number,
  type: ChartType,
  preferred: FeedMeasure,
): LlChart {
  let bottleTotal = 0;
  let nursingTotal = 0;
  let days = 0;
  const bottleBuckets: BucketAmount[] = [];
  const nursingBuckets: BucketAmount[] = [];

  for (const bucket of buckets) {
    let millilitres = 0;
    let minutes = 0;

    for (const entry of entries) {
      if (entry.kind !== "feed") continue;
      if (entry.occurred_at < bucket.start || entry.occurred_at >= bucket.end) continue;

      if (entry.feed_kind === "breast_left" || entry.feed_kind === "breast_right") {
        minutes += nursingMinutes(entry, now);
      } else if (entry.feed_kind === "bottle" && entry.amount_unit === "ml") {
        millilitres += entry.amount ?? 0;
      }
    }

    bottleTotal += millilitres;
    nursingTotal += minutes;
    days += bucket.days;
    bottleBuckets.push({ bucket, total: millilitres });
    nursingBuckets.push({ bucket, total: minutes });
  }

  const hasBottle = bottleBuckets.some(({ total }) => total > 0);
  const hasNursing = nursingBuckets.some(({ total }) => total > 0);
  const measure = activeMeasure(preferred, hasBottle, hasNursing);
  const bottle = measure === "bottle";
  const totals = bottle ? bottleBuckets : nursingBuckets;
  // The whole chart shares one axis, so hours only take over once even the
  // biggest day reaches the threshold; otherwise small days read as 0.2 h.
  const hours = !bottle && maxPerDay(nursingBuckets) >= NURSING_HOUR_THRESHOLD;
  const unit: AmountUnit = bottle ? "ml" : hours ? "h" : "min";
  const total = (bottle ? bottleTotal : nursingTotal) / (hours ? 60 : 1);
  const points = totals.map(({ bucket, total: bucketTotal }) =>
    feedAmountPoint(bucket, bucketTotal, unit),
  );

  // A switch only makes sense when both measures were logged in this range.
  const toggles: ChartToggle[] | undefined =
    hasBottle && hasNursing
      ? [
          { id: "bottle", label: "Bottle", active: bottle },
          { id: "nursing", label: "Nursing", active: !bottle },
        ]
      : undefined;

  const config: ChartConfig = {
    title: "Feed amount",
    icon: "milk",
    subtitle: amountSubtitle(measure, days, total, unit),
    points,
    color: bottle ? "var(--feed)" : "var(--nursing)",
    type,
    yUnit: unit,
    toggles,
    toggleLabel: "Feed measure",
  };
  const element = new LlChart();
  element.configure(config);
  return element;
}

/** Keep the user's choice when it has data, otherwise fall back to the other. */
function activeMeasure(
  preferred: FeedMeasure,
  hasBottle: boolean,
  hasNursing: boolean,
): FeedMeasure {
  if (preferred === "bottle" && hasBottle) return "bottle";
  if (preferred === "nursing" && hasNursing) return "nursing";
  if (hasBottle) return "bottle";
  if (hasNursing) return "nursing";
  return preferred;
}

/** One bucket of a feed measure, normalised per day for longer ranges. */
function feedAmountPoint(bucket: Bucket, total: number, unit: AmountUnit): ChartPoint {
  // Totals arrive in the measure's base unit (ml or minutes); hours are a display
  // conversion so the plotted value and the copy always use the same unit.
  const value = unit === "h" ? total / 60 : total;
  const perDay = value / bucket.days;
  return {
    label: bucket.label,
    title: bucket.title,
    value: perDay,
    reading: bucket.days === 1 ? amountReading(value, unit) : perDayAmountReading(perDay, unit),
    detail: bucket.days > 1 ? `${amountReading(value, unit)} total` : undefined,
  };
}

/** The largest per-day amount in a set; multi-day buckets are averaged first. */
function maxPerDay(amounts: BucketAmount[]): number {
  return amounts.reduce((max, { bucket, total }) => Math.max(max, total / bucket.days), 0);
}

/** Breast feeds carry minutes when logged directly, or a start/end when timed. */
function nursingMinutes(entry: Entry, now: number): number {
  if (entry.amount != null && entry.amount_unit === "min") return entry.amount;
  return Math.max(0, ((entry.ended_at ?? now) - entry.occurred_at) / 60_000);
}

function amountReading(value: number, unit: AmountUnit): string {
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${text} ${unit}`;
}

function perDayAmountReading(value: number, unit: AmountUnit): string {
  return `${oneDecimal(value)} ${unit} / day`;
}

/** The average under the title, or a plain empty-state note. */
function amountSubtitle(
  measure: FeedMeasure,
  days: number,
  total: number,
  unit: AmountUnit,
): string {
  if (total <= 0) return "No feed amounts logged in this range";
  const label = measure === "bottle" ? "Bottle" : "Nursing";
  return `${label} ${oneDecimal(total / days)} ${unit}/day`;
}

/** "4 feeds", "6.5 h" — the tooltip reading for one day. */
function totalReading(value: number, unit: string): string {
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${text} ${noun(text, unit)}`;
}

/** "4.2 feeds / day" — the tooltip reading for a week or month bucket. */
function perDayReading(value: number, unit: string): string {
  const text = oneDecimal(value);
  return `${text} ${noun(text, unit)} / day`;
}

/** "4.2 feeds per day on average" — the line under the chart title. */
function averageReading(value: number, unit: string): string {
  const text = oneDecimal(value);
  return `${text} ${noun(text, unit)} per day on average`;
}

function oneDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

function noun(text: string, unit: string): string {
  if (unit === "h") return "h";
  return text === "1" ? unit.replace(/s$/, "") : unit;
}

/** The average gap between feeds in the selected range, or an empty state. */
function gapCard(gap: string | null): string {
  const body = gap
    ? `<b class="big-number">${esc(gap)}</b><small class="note">on average</small>`
    : `
      <div class="empty-state">
        <span class="empty-state-icon">${ic("clock", 24)}</span>
        <span>
          <b>Not enough data yet</b>
          <small class="note">Log two or more feeds in this range and the average gap appears here.</small>
        </span>
      </div>
    `;
  return `<section class="card"><h2 class="ch">Time between feeds</h2>${body}</section>`;
}

/** Chip list of poop colours in the selected range, most common first. */
function poopChips(counts: Map<PoopColor, number>): string {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([color, count]) => {
      const dot = POOP_COLORS.find((option) => option.id === color)?.dot ?? "transparent";
      return (
        `<span class="chip"><span class="dot" style="background:${esc(dot)}"></span>${esc(labelOf(POOP_COLORS, color))} ×${count}</span>`
      );
    })
    .join("");
}

defineComponent("ll-trends", LlTrends);
