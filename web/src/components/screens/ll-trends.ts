import moment from "moment";
import { defineComponent, LLComponent } from "../../core/component";
import { fromHtml } from "../../core/dom";
import { ALERT_POOP_COLORS, POOP_COLORS, labelOf } from "../../data/model";
import type { Entry, PoopColor } from "../../data/model";
import { nursingMinutesIn, overlaps, sleepMsIn } from "../../data/day-totals";
import { store } from "../../data/store";
import { dur, esc } from "../../format";
import { ic } from "../../icons";
import { intlLocale, t } from "../../i18n";
import { LlChart } from "../ui/ll-chart";
import type { ChartConfig, ChartPoint, ChartToggle, ChartType } from "../ui/ll-chart";
import "./ll-trends.css";

const HOUR = 3_600_000;

/** The look-back windows offered above the charts. */
const RANGES = [
  { id: "week", label: "trends.range.week", summary: "trends.summary.week" },
  { id: "month", label: "trends.range.month", summary: "trends.summary.month" },
  { id: "quarter", label: "trends.range.quarter", summary: "trends.summary.quarter" },
  { id: "year", label: "trends.range.year", summary: "trends.summary.year" },
] as const;

const TYPES = [
  { id: "bar", label: "trends.type.bar", icon: "chart-column" },
  { id: "line", label: "trends.type.line", icon: "chart-line" },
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
  /** "feed", "diaper" or "h". */
  unit: string;
  /** Raw units in a bucket: a count, or hours slept. */
  measure: (entries: Entry[], now: number, bucket: Bucket) => number;
  /** Duration metrics include entries that started before the bucket. */
  overlaps?: true;
}

/** Seven-day, month and longer-range trends: feeds, sleep, diapers and poop. */
export class LlTrends extends LLComponent {
  private range: RangeId = "week";
  private chartType: ChartType = "line";
  private feedMeasure: FeedMeasure = "bottle";

  protected template(): string {
    return `
      <h1>${t("trends.title")}</h1>
      <div class="trend-toolbar">
        <p class="sub" data-slot="summary"></p>
        <div class="type-switch" data-slot="type" role="tablist" aria-label="${t("trends.chartType")}"></div>
      </div>
      <div class="range-switch" data-slot="range" role="tablist" aria-label="${t("trends.timeRange")}"></div>
      <div class="trend-cards" data-slot="cards"></div>
    `;
  }

  protected mount(): void {
    const rangeOption = RANGES.find((option) => option.id === this.range);
    const summary = this.$('[data-slot="summary"]');
    if (summary) summary.textContent = rangeOption ? t(rangeOption.summary) : "";

    const switcher = this.$('[data-slot="range"]');
    if (switcher) {
      switcher.innerHTML = RANGES.map(
        (option) =>
          `<button class="range-tab" type="button" role="tab" aria-selected="${
            option.id === this.range
          }" data-range="${option.id}">${t(option.label)}</button>`,
      ).join("");
    }

    const typeSwitcher = this.$('[data-slot="type"]');
    if (typeSwitcher) {
      typeSwitcher.innerHTML = TYPES.map((option) => {
        const label = t(option.label);
        const aria = t("trends.chartAria", { label });
        return `<button class="type-tab" type="button" role="tab" title="${aria}" aria-label="${aria}" aria-selected="${
          option.id === this.chartType
        }" data-type="${option.id}">${ic(option.icon, 16)}<span>${label}</span></button>`;
      }).join("");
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
          <h2 class="ch">${esc(t("trends.poopColours"))}</h2>
          <div class="chips">${poop.size ? poopChips(poop) : `<span class="note">${esc(t("trends.noPoop"))}</span>`}</div>
          ${flagged ? `<p class="note">${esc(t("trends.poopWarning"))}</p>` : ""}
        </section>
        `,
      ),
    );
  }

  protected subscribe(): void {
    this.watch(store);
    this.watchLanguage();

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
    title: "trends.metric.feeds",
    icon: "milk",
    color: "var(--feed)",
    unit: "feed",
    measure: (entries) => entries.filter((entry) => entry.kind === "feed").length,
  },
  {
    title: "trends.metric.sleep",
    icon: "moon",
    color: "var(--sleep)",
    unit: "h",
    overlaps: true,
    // A night that starts before midnight contributes only its post-midnight
    // part here; the event is still one row in History.
    measure: (entries, now, bucket) =>
      sleepMsIn(entries, bucket.start, bucket.end, now) / HOUR,
  },
  {
    title: "trends.metric.diapers",
    icon: "droplet",
    color: "var(--diaper)",
    unit: "diaper",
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
        title: day.format("ddd D MMM"),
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
        label: start.format("D MMM"),
        title: t("trends.weekOf", { date: start.format("D MMM") }),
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
    const bucketEntries = entries.filter((entry) =>
      metric.overlaps
        ? overlaps(entry.occurred_at, entry.ended_at ?? now, bucket.start, bucket.end)
        : entry.occurred_at >= bucket.start && entry.occurred_at < bucket.end,
    );
    const raw = metric.measure(bucketEntries, now, bucket);
    const perDay = raw / bucket.days;
    total += raw;
    days += bucket.days;
    return {
      label: bucket.label,
      title: bucket.title,
      value: perDay,
      reading: bucket.days === 1 ? totalReading(raw, metric.unit) : perDayReading(perDay, metric.unit),
      detail:
        bucket.days > 1
          ? t("trends.readingTotal", { reading: totalReading(raw, metric.unit) })
          : undefined,
    };
  });

  const average = days ? total / days : 0;
  const config: ChartConfig = {
    title: t(metric.title),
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

      if (entry.feed_kind === "bottle") {
        // Millilitres are a point, not a duration: they stay on the day the
        // feed was logged.
        if (
          entry.amount_unit === "ml" &&
          entry.occurred_at >= bucket.start &&
          entry.occurred_at < bucket.end
        ) {
          millilitres += entry.amount ?? 0;
        }
        continue;
      }

      // Nursing time is a duration and can cross midnight. The helper clips it
      // to the bucket, whether the length is logged in minutes or timed.
      minutes += nursingMinutesIn(entry, bucket.start, bucket.end, now);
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
          { id: "bottle", label: t("trends.bottle"), active: bottle },
          { id: "nursing", label: t("trends.nursing"), active: !bottle },
        ]
      : undefined;

  const config: ChartConfig = {
    title: t("trends.feedAmount"),
    icon: "milk",
    subtitle: amountSubtitle(measure, days, total, unit),
    points,
    color: bottle ? "var(--feed)" : "var(--nursing)",
    type,
    yUnit: t(`trends.unit.${unit}`),
    toggles,
    toggleLabel: t("trends.feedMeasure"),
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
    detail:
      bucket.days > 1
        ? t("trends.readingTotal", { reading: amountReading(value, unit) })
        : undefined,
  };
}

/** The largest per-day amount in a set; multi-day buckets are averaged first. */
function maxPerDay(amounts: BucketAmount[]): number {
  return amounts.reduce((max, { bucket, total }) => Math.max(max, total / bucket.days), 0);
}

function amountReading(value: number, unit: AmountUnit): string {
  return `${numberText(value)} ${t(`trends.unit.${unit}`)}`;
}

function perDayAmountReading(value: number, unit: AmountUnit): string {
  return t("trends.readingPerDay", {
    value: oneDecimal(value),
    unit: t(`trends.unit.${unit}`),
  });
}

/** The average under the title, or a plain empty-state note. */
function amountSubtitle(
  measure: FeedMeasure,
  days: number,
  total: number,
  unit: AmountUnit,
): string {
  if (total <= 0) return t("trends.noFeedAmounts");
  const label = measure === "bottle" ? t("trends.bottle") : t("trends.nursing");
  return t("trends.feedAmountSubtitle", {
    measure: label,
    value: oneDecimal(total / days),
    unit: t(`trends.unit.${unit}`),
  });
}

/** "4 feeds", "6.5 h" — the tooltip reading for one day. */
function totalReading(value: number, unit: string): string {
  return `${numberText(value)} ${unitLabel(value, unit)}`;
}

/** "4.2 feeds / day" — the tooltip reading for a week or month bucket. */
function perDayReading(value: number, unit: string): string {
  return t("trends.readingPerDay", {
    value: oneDecimal(value),
    unit: unitLabel(value, unit),
  });
}

/** "4.2 feeds per day on average" — the line under the chart title. */
function averageReading(value: number, unit: string): string {
  return t("trends.readingAverage", {
    value: oneDecimal(value),
    unit: unitLabel(value, unit),
  });
}

/** The unit's word, pluralised for counts of feeds and diapers. */
function unitLabel(value: number, unit: string): string {
  if (unit === "feed" || unit === "diaper") {
    return t(`trends.unit.${unit}`, { count: value });
  }
  return t(`trends.unit.${unit}`);
}

function oneDecimal(value: number): string {
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1 }).format(value);
}

function numberText(value: number): string {
  return Number.isInteger(value) ? String(value) : oneDecimal(value);
}

/** The average gap between feeds in the selected range, or an empty state. */
function gapCard(gap: string | null): string {
  const body = gap
    ? `<b class="big-number">${esc(gap)}</b><small class="note">${esc(t("trends.onAverage"))}</small>`
    : `
      <div class="empty-state">
        <span class="empty-state-icon">${ic("clock", 24)}</span>
        <span>
          <b>${esc(t("trends.notEnough"))}</b>
          <small class="note">${esc(t("trends.notEnoughBody"))}</small>
        </span>
      </div>
    `;
  return `<section class="card"><h2 class="ch">${esc(t("trends.timeBetweenFeeds"))}</h2>${body}</section>`;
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
