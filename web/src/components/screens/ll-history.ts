import moment from "moment";
import { defineComponent, LLComponent } from "../../core/component";
import { LL, ui } from "../../core/ui-store";
import type { DayChangeDetail, HistoryFilter } from "../../core/ui-store";
import type { ChoiceOption } from "../../data/model";
import { store } from "../../data/store";
import { ic } from "../../icons";
import { t } from "../../i18n";
import type { LlChipGroup } from "../ui/ll-chip-group";
import type { LlDayNav } from "../ui/ll-day-nav";
import { LlLogList } from "../ui/ll-log-list";
import { LlPhotoGrid } from "../ui/ll-photo-grid";
import "./ll-history.css";

const FILTERS: ChoiceOption<HistoryFilter>[] = [
  { id: "all", label: "history.filter.all" },
  { id: "feed", label: "history.filter.feed", icon: "milk" },
  { id: "sleep", label: "history.filter.sleep", icon: "moon" },
  { id: "diaper", label: "history.filter.diaper", icon: "droplet" },
  { id: "mood", label: "history.filter.mood", icon: "heart" },
  { id: "photo", label: "history.filter.photo", icon: "camera" },
];

/** The empty panel reads differently for each filter. */
const EMPTY_COPY: Record<Exclude<HistoryFilter, "photo">, { icon: string; title: string; body: string }> = {
  all: {
    icon: "book-open",
    title: "history.empty.all.title",
    body: "history.empty.all.body",
  },
  feed: { icon: "milk", title: "history.empty.feed.title", body: "history.empty.feed.body" },
  sleep: { icon: "moon", title: "history.empty.sleep.title", body: "history.empty.sleep.body" },
  diaper: {
    icon: "droplet",
    title: "history.empty.diaper.title",
    body: "history.empty.diaper.body",
  },
  mood: { icon: "heart", title: "history.empty.mood.title", body: "history.empty.mood.body" },
};

/** Day-by-day history with kind filters and a photo gallery. */
export class LlHistory extends LLComponent {
  private list: LlLogList | null = null;
  private gallery: LlPhotoGrid | null = null;

  protected template(): string {
    return `
      <header class="history-head">
        <h1>${t("history.title")}</h1>
        <button class="today-jump" type="button" data-action="today" hidden>${t("common.today")}</button>
      </header>
      <ll-day-nav data-role="day"></ll-day-nav>
      <ll-chip-group data-role="filters"></ll-chip-group>
      <ll-photo-grid hidden></ll-photo-grid>
      <ll-log-list class="history-log"></ll-log-list>
      <section class="history-empty" data-slot="empty" hidden>
        <span class="history-empty-icon" data-slot="empty-icon">${ic("book-open", 22)}</span>
        <b data-slot="empty-title"></b>
        <small data-slot="empty-body"></small>
      </section>
    `;
  }

  protected mount(): void {
    this.list = this.querySelector<LlLogList>("ll-log-list");
    this.gallery = this.querySelector<LlPhotoGrid>("ll-photo-grid");

    this.querySelector<LlChipGroup>('[data-role="filters"]')?.configure({
      options: FILTERS,
      value: ui.historyFilter,
      toggle: false,
    });
    this.paint();
  }

  protected subscribe(): void {
    // A full re-render would rebuild the filter row and lose its scroll
    // position, so store changes only repaint the timeline and gallery.
    this.watch(store, () => this.paint());
    this.watchLanguage();

    this.addEventListener(LL.dayChange, (event) => {
      const { delta } = (event as CustomEvent<DayChangeDetail>).detail;
      const next = moment(ui.historyDay).add(delta, "days");
      if (next.isAfter(moment(), "day")) return;
      ui.setHistoryDay(next.valueOf());
      this.paint();
    });

    this.addEventListener("ll-change", (event) => {
      if ((event.target as HTMLElement).dataset.role === "filters") {
        ui.setHistoryFilter((event as CustomEvent<{ value: HistoryFilter | null }>).detail.value ?? "all");
        this.paint();
      }
    });

    this.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest('[data-action="today"]')) {
        ui.setHistoryDay(moment().startOf("day").valueOf());
        this.paint();
      }
    });
  }

  private paint(): void {
    const day = moment(ui.historyDay);
    const isToday = day.isSame(moment(), "day");
    const isYesterday = day.isSame(moment().subtract(1, "day"), "day");
    const dayEnd = day.clone().add(1, "day").valueOf();

    const dayEntries = store.entries.filter(
      (entry) => entry.occurred_at >= day.valueOf() && entry.occurred_at < dayEnd,
    );

    const filter = ui.historyFilter;
    const entries =
      filter === "all" || filter === "photo"
        ? dayEntries
        : dayEntries.filter((entry) => entry.kind === filter);

    const nav = this.querySelector<LlDayNav>('[data-role="day"]');
    if (nav) {
      nav.setAttribute(
        "label",
        isToday
          ? t("common.today")
          : isYesterday
            ? t("common.yesterday")
            : day.format("ddd D MMM"),
      );
      nav.setAttribute(
        "sub",
        `${day.format("dddd D MMM")} · ${t("history.entries", { count: dayEntries.length })}`,
      );
      nav.toggleAttribute("can-next", !isToday);
    }

    const todayJump = this.querySelector<HTMLButtonElement>('[data-action="today"]');
    if (todayJump) todayJump.hidden = isToday;

    if (this.list) {
      this.list.hidden = filter === "photo" || entries.length === 0;
      if (!this.list.hidden) this.list.setEntries(entries);
    }

    if (this.gallery) {
      this.gallery.hidden = filter !== "photo";
      if (filter === "photo") {
        this.gallery.setEntries(
          dayEntries.filter((entry) => entry.photo),
          t("history.noPhotos"),
        );
      }
    }

    const empty = this.$('[data-slot="empty"]');
    if (empty) {
      empty.hidden = filter === "photo" || entries.length > 0;
      if (!empty.hidden) {
        const copy = EMPTY_COPY[filter === "photo" ? "all" : filter];
        const icon = this.$('[data-slot="empty-icon"]');
        const title = this.$('[data-slot="empty-title"]');
        const body = this.$('[data-slot="empty-body"]');
        if (icon) icon.innerHTML = ic(copy.icon, 22);
        if (title) title.textContent = t(copy.title);
        if (body) body.textContent = t(copy.body);
      }
    }
  }
}

defineComponent("ll-history", LlHistory);
