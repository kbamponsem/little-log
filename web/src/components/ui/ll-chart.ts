import { defineComponent, LLComponent } from "../../core/component";
import { esc } from "../../format";
import { ic } from "../../icons";
import { intlLocale, t } from "../../i18n";
import "./ll-chart.css";

export type ChartType = "bar" | "line";

/** One point: the value, its tooltip copy, and the x-axis label. */
export interface ChartPoint {
  /** Short x-axis label. */
  label: string;
  /** Tooltip heading — the full day, week or month. */
  title: string;
  /** Charted value. Multi-day buckets should already be normalised per day. */
  value: number;
  /** The reading shown in the tooltip, e.g. "4.2 feeds / day". */
  reading: string;
  /** Optional second tooltip line, e.g. a total for a weekly bucket. */
  detail?: string;
}

/** A segmented switch in the chart header, e.g. Bottle / Nursing. */
export interface ChartToggle {
  id: string;
  label: string;
  active: boolean;
}

export interface ChartConfig {
  title: string;
  icon: string;
  /** Muted line under the title, e.g. "4.2 per day on average". */
  subtitle?: string;
  points: ChartPoint[];
  /** Series colour, e.g. `var(--feed)`. */
  color: string;
  /** Bars read individual buckets; a line reads the shape between them. */
  type?: ChartType;
  /** Unit shown above the y-axis, e.g. "min" or "ml". */
  yUnit?: string;
  /** Optional header switch; the component emits `ll-toggle` when one is picked. */
  toggles?: ChartToggle[];
  /** Accessible name for the toggle group. */
  toggleLabel?: string;
}

const CHART_HEIGHT = 172;
const PAD = { top: 10, right: 8, bottom: 24, left: 34 };

interface Geometry {
  left: number;
  slot: number;
  count: number;
  top: number;
  height: number;
  max: number;
}

/**
 * A card with a bar or line chart in the shadcn/ui style: muted dashed
 * gridlines, light axis labels, rounded bars / a smooth line, and a tooltip
 * that follows the pointer.
 *
 * The SVG is drawn against the measured width so text stays crisp on phones
 * and in the two-up tablet layout; a ResizeObserver re-draws on reflow.
 * Tooltips are HTML over the SVG, which keeps the rounded card, border and
 * shadow that a pure-SVG tooltip cannot carry.
 */
export class LlChart extends LLComponent {
  private config: ChartConfig = {
    title: "",
    icon: "",
    points: [],
    color: "var(--feed)",
  };
  private observer: ResizeObserver | null = null;
  private width = 0;
  private hideTimer = 0;
  private geometry: Geometry | null = null;

  configure(config: ChartConfig): void {
    this.config = config;
    this.render();
  }

  protected template(): string {
    const { title, icon, subtitle, toggles, toggleLabel } = this.config;
    const switcher = toggles?.length
      ? `<div class="chart-toggle" data-role="toggles" role="tablist" aria-label="${esc(
          toggleLabel ?? t("chart.measure"),
        )}">${toggles
          .map(
            (toggle) =>
              `<button class="chart-toggle-tab" type="button" role="tab" aria-selected="${
                toggle.active
              }" data-toggle="${esc(toggle.id)}">${esc(toggle.label)}</button>`,
          )
          .join("")}</div>`
      : "";
    return `
      <section class="card chart-card">
        <header class="chart-head">
          <div>
            <h2 class="ch">${icon ? ic(icon, 22) : ""}${esc(title)}</h2>
            ${subtitle ? `<p class="chart-sub">${esc(subtitle)}</p>` : ""}
          </div>
          ${switcher}
        </header>
        <div class="chart-plot" data-role="plot"></div>
      </section>
    `;
  }

  protected mount(): void {
    this.bindToggles();
    const plot = this.$('[data-role="plot"]');
    if (!plot) return;
    this.draw(plot);
    this.bindTooltip(plot);

    if (!this.observer) {
      this.observer = new ResizeObserver(() => {
        const next = this.$('[data-role="plot"]');
        if (!next) return;
        if (Math.abs(next.clientWidth - this.width) < 0.5) return;
        this.draw(next);
      });
      this.observer.observe(this);
    }
  }

  protected override disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    window.clearTimeout(this.hideTimer);
  }

  private draw(plot: HTMLElement): void {
    const width = plot.clientWidth;
    this.width = width;
    if (width < 60) return;

    const { points, color, title, subtitle, type = "bar", yUnit } = this.config;
    const n = points.length;
    if (!n) return;

    // The unit gets its own line above the top tick, so the plot grows to keep
    // the same drawing height instead of squeezing the chart.
    const chartHeight = yUnit ? CHART_HEIGHT + 16 : CHART_HEIGHT;
    const top = yUnit ? PAD.top + 16 : PAD.top;
    const plotW = width - PAD.left - PAD.right;
    const plotH = chartHeight - top - PAD.bottom;
    const bottom = top + plotH;
    const { max, ticks, step } = niceScale(Math.max(...points.map((point) => point.value), 0));
    const yOf = (value: number): number => bottom - (value / max) * plotH;

    const slot = plotW / n;
    const allZero = points.every((point) => point.value === 0);
    const centerX = (index: number): number => PAD.left + slot * index + slot / 2;

    const unitLabel = yUnit
      ? `<text class="chart-axis-unit" x="${PAD.left - 8}" y="${top - 8}" text-anchor="end">${esc(yUnit)}</text>`
      : "";

    const grid = ticks
      .map((tick) => {
        const y = yOf(tick);
        return `<line class="chart-grid-line" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y}" y2="${y}"/>`;
      })
      .join("");

    const yLabels = ticks
      .map((tick) => {
        const y = yOf(tick);
        return `<text class="chart-tick" x="${PAD.left - 8}" y="${y + 4}" text-anchor="end">${tickLabel(tick, step)}</text>`;
      })
      .join("");

    const xLabels = labelIndexes(n, plotW)
      .map((index) => {
        const point = points[index];
        const first = index === 0;
        const last = index === n - 1;
        const x = first ? PAD.left : last ? width - PAD.right : centerX(index);
        const anchor = first ? "start" : last ? "end" : "middle";
        return `<text class="chart-tick" x="${x}" y="${chartHeight - 5}" text-anchor="${anchor}">${esc(point.label)}</text>`;
      })
      .join("");

    const bars =
      type === "line"
        ? ""
        : points
            .map((point, index) => {
              const gap = n > 20 ? 3 : n > 12 ? 5 : 8;
              const barW = Math.max(2, slot - gap);
              const radius = Math.min(barW / 2, n > 20 ? 2 : 4);
              const height = (point.value / max) * plotH;
              if (height <= 0) return "";
              const x = PAD.left + slot * index + (slot - barW) / 2;
              const delay = Math.min(index, 14) * 12;
              return `<path class="chart-bar" data-index="${index}" style="animation-delay:${delay}ms" fill="${esc(color)}" d="${barPath(x, bottom - height, barW, height, radius)}"/>`;
            })
            .join("");

    const series =
      type === "line" && !allZero
        ? lineSeries(points, centerX, yOf, bottom, color, n, lineColor(color))
        : "";

    const empty = allZero
      ? `<text class="chart-empty" x="${PAD.left + plotW / 2}" y="${top + plotH / 2}" text-anchor="middle">${esc(t("chart.noData"))}</text>`
      : "";

    plot.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${chartHeight}" role="img" aria-label="${esc(
        `${title}${subtitle ? `. ${subtitle}` : ""}`,
      )}">
        ${grid}
        <line class="chart-axis-line" x1="${PAD.left}" x2="${width - PAD.right}" y1="${bottom}" y2="${bottom}"/>
        ${unitLabel}
        ${yLabels}
        ${xLabels}
        ${bars}
        ${series}
        ${empty}
        <line class="chart-guide" data-role="guide" y1="${top}" y2="${bottom}"/>
        <circle class="chart-focus" data-role="focus" r="5" fill="var(--paper)" stroke="${esc(
          lineColor(color),
        )}" stroke-width="2.5"/>
      </svg>
      <div class="chart-tip" data-role="tip" hidden></div>
    `;
    this.geometry = { left: PAD.left, slot, count: n, top, height: plotH, max };
  }

  /** A toggle is a request to the parent; the parent owns which series is active. */
  private bindToggles(): void {
    const switcher = this.$('[data-role="toggles"]');
    this.on(switcher, "click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-toggle]");
      if (!button || button.getAttribute("aria-selected") === "true") return;
      const id = button.dataset.toggle;
      if (id) this.emit("ll-toggle", { id });
    });
  }

  private bindTooltip(plot: HTMLElement): void {
    const show = (clientX: number): void => {
      const tip = plot.querySelector<HTMLElement>('[data-role="tip"]');
      const geometry = this.geometry;
      if (!tip || !geometry) return;

      const x = clientX - plot.getBoundingClientRect().left;
      const index = Math.floor((x - geometry.left) / geometry.slot);
      if (index < 0 || index >= geometry.count) return;

      const point = this.config.points[index];
      if (!point) return;

      tip.innerHTML = `
        <span class="chart-tip-title">${esc(point.title)}</span>
        <span class="chart-tip-row"><i class="chart-tip-dot" style="background:${esc(
          lineColor(this.config.color),
        )}"></i>${esc(point.reading)}</span>
        ${point.detail ? `<span class="chart-tip-detail">${esc(point.detail)}</span>` : ""}
      `;
      tip.hidden = false;

      const half = tip.offsetWidth / 2;
      const center = geometry.left + geometry.slot * index + geometry.slot / 2;
      const left = Math.min(Math.max(center, half + 4), this.width - half - 4);
      tip.style.left = `${left}px`;

      this.mark(plot, index, center, geometry);
    };

    plot.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch") return;
      show(event.clientX);
    });

    plot.addEventListener("pointerdown", (event) => {
      show(event.clientX);
      window.clearTimeout(this.hideTimer);
      this.hideTimer = window.setTimeout(() => this.hideTooltip(plot), 4000);
    });

    plot.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "touch") this.hideTooltip(plot);
    });
  }

  /** Highlight the hovered bucket: the bar firms up, the line gains a guide + focus. */
  private mark(
    plot: HTMLElement,
    index: number,
    center: number,
    geometry: Geometry,
  ): void {
    for (const bar of plot.querySelectorAll<SVGPathElement>(".chart-bar")) {
      bar.classList.toggle("is-active", Number(bar.dataset.index) === index);
    }

    const point = this.config.points[index];
    if (!point) return;
    const y = geometry.top + geometry.height - (point.value / geometry.max) * geometry.height;

    const guide = plot.querySelector<SVGLineElement>('[data-role="guide"]');
    if (guide) {
      guide.setAttribute("x1", String(center));
      guide.setAttribute("x2", String(center));
      guide.classList.add("is-active");
    }

    const focus = plot.querySelector<SVGCircleElement>('[data-role="focus"]');
    if (focus && this.config.type === "line") {
      focus.setAttribute("cx", String(center));
      focus.setAttribute("cy", String(y));
      focus.classList.add("is-active");
    }
  }

  private hideTooltip(plot: HTMLElement): void {
    const tip = plot.querySelector<HTMLElement>('[data-role="tip"]');
    if (tip) tip.hidden = true;
    for (const bar of plot.querySelectorAll(".chart-bar")) bar.classList.remove("is-active");
    plot.querySelector('[data-role="guide"]')?.classList.remove("is-active");
    plot.querySelector('[data-role="focus"]')?.classList.remove("is-active");
  }
}

/** The line and its translucent area, drawn as one smooth path. */
function lineSeries(
  points: ChartPoint[],
  centerX: (index: number) => number,
  yOf: (value: number) => number,
  bottom: number,
  color: string,
  count: number,
  strokeColor: string,
): string {
  const coords = points.map((point, index) => ({ x: centerX(index), y: yOf(point.value) }));
  const line = smoothPath(coords);
  const area = `${line} L${coords[coords.length - 1].x},${bottom} L${coords[0].x},${bottom} Z`;
  const dots =
    count <= 14
      ? coords
          .map(
            (coord, index) =>
              `<circle class="chart-dot" data-index="${index}" cx="${coord.x}" cy="${coord.y}" r="${
                count > 7 ? 2.4 : 3.2
              }" fill="${esc(strokeColor)}" stroke="var(--paper)" stroke-width="1.6"/>`,
          )
          .join("")
      : "";

  return `
    <path class="chart-area" fill="${esc(color)}" d="${area}"/>
    <path class="chart-line" fill="none" stroke="${esc(strokeColor)}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="${line}"/>
    ${dots}
  `;
}

/**
 * Pastel tokens are lovely as fills but wash out as a 2px line on paper, so
 * pull the series colour toward the text colour just for the stroke and dots.
 */
function lineColor(color: string): string {
  return `color-mix(in srgb, ${color} 72%, var(--ink) 28%)`;
}

/**
 * A smooth curve through every point. Horizontal control handles keep the
 * curve from overshooting the buckets — a monotone line, not a spline.
 */
function smoothPath(points: Array<{ x: number; y: number }>): string {
  if (!points.length) return "";
  let path = `M${points[0].x},${points[0].y}`;
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1];
    const current = points[index];
    const mid = (previous.x + current.x) / 2;
    path += ` C${mid},${previous.y} ${mid},${current.y} ${current.x},${current.y}`;
  }
  return path;
}

/** Rounded top corners, square foot — the bar shape shadcn charts use. */
function barPath(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, width / 2, height);
  return [
    `M${x},${y + height}`,
    `L${x},${y + r}`,
    `Q${x},${y} ${x + r},${y}`,
    `L${x + width - r},${y}`,
    `Q${x + width},${y} ${x + width},${y + r}`,
    `L${x + width},${y + height}`,
    "Z",
  ].join(" ");
}

/** A round maximum and evenly spaced ticks, so labels read as 0, 2, 4… */
function niceScale(rawMax: number): { max: number; ticks: number[]; step: number } {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return { max: 1, ticks: [0, 1], step: 1 };

  const rough = rawMax / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const residual = rough / magnitude;
  const step = (residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10) * magnitude;
  const max = Math.ceil(rawMax / step) * step;

  const ticks: number[] = [];
  for (let value = 0; value <= max + step / 1000; value += step) ticks.push(value);
  return { max, ticks, step };
}

function tickLabel(value: number, step: number): string {
  if (Number.isInteger(value)) return String(value);
  // Keep enough precision for the step: a 0.01 scale must not print four 0.0s.
  const decimals = Math.min(3, Math.max(1, Math.ceil(-Math.log10(step))));
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: decimals }).format(value);
}

/**
 * Which x labels to show for `count` points. Dense ranges drop labels rather
 * than letting them collide; the first and last are always kept.
 */
function labelIndexes(count: number, plotWidth: number): number[] {
  const minGap = count <= 7 ? 30 : count <= 12 ? 24 : 44;
  const maxLabels = Math.max(2, Math.floor(plotWidth / minGap));
  const every = Math.max(1, Math.ceil(count / maxLabels));
  const indexes: number[] = [];
  for (let index = 0; index < count; index += every) indexes.push(index);

  const last = indexes[indexes.length - 1];
  if (last !== count - 1) {
    if (count - 1 - last < every * 0.6) indexes.pop();
    indexes.push(count - 1);
  }
  return indexes;
}

defineComponent("ll-chart", LlChart);
