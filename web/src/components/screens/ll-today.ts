import moment from "moment";
import { defineComponent, LLComponent } from "../../core/component";
import { appendSlot } from "../../core/dom";
import { ui } from "../../core/ui-store";
import { store } from "../../data/store";
import { ageStr, ago, dur, entryTitle } from "../../format";
import { ic } from "../../icons";
import { t } from "../../i18n";
import { LlStat } from "../ui/ll-stat";
import { LlTile } from "../ui/ll-tile";
import "./ll-today.css";

/** The Today screen: summary stats and four big actions. */
export class LlToday extends LLComponent {
  private checkinTimer = 0;
  private feedPoll = 0;

  protected template(): string {
    return `
      <header class="today-head">
        <h1 data-slot="title">${t("common.appName")}</h1>
        <button class="cog" type="button" data-action="settings" aria-label="${t("common.settings")}">
          ${ic("settings", 28)}
        </button>
      </header>
      <p class="sub" data-slot="sub"></p>
      <div class="stats" data-slot="stats"></div>
      <button class="checkin" type="button" data-slot="checkin" data-action="mood" hidden>
        <span class="checkin-copy">
          <span class="checkin-icon">${ic("heart", 26)}</span>
          <span>
            <b>${t("today.dailyCheckin")}</b>
            <small>${t("today.howHasBabyFeltToday")}</small>
          </span>
        </span>
        <span class="chip">${t("today.logMood")}</span>
      </button>
      <div class="tiles" data-slot="tiles"></div>
      <div class="links">
        <button class="link" type="button" data-action="past-nap">${t("today.pastNap")}</button>
      </div>
    `;
  }

  protected mount(): void {
    this.renderHead();
    this.renderStats();
    this.renderTiles();
    this.renderCheckin();
  }

  protected subscribe(): void {
    this.watch(store);
    this.watchLanguage();
    this.checkinTimer = window.setInterval(() => this.renderCheckin(), 30_000);
    // A feed or sleep can also be stopped, paused or resumed from its
    // notification, which writes the row without telling this WebView. Check
    // for that, but only re-render when the running session actually changed.
    this.feedPoll = window.setInterval(() => {
      void store.refreshIfSessionChanged().catch(() => undefined);
    }, 10_000);
    this.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-action='past-nap']")) {
        ui.openSheet({ name: "sleep" });
        return;
      }
      if (target.closest("[data-action='mood']")) {
        ui.openSheet({ name: "mood" });
        return;
      }
      if (target.closest("[data-action='settings']")) {
        ui.openOverlay("settings");
        return;
      }
    });
    this.addEventListener("ll-tile-press", (event) => {
      void this.onTile(
        (event as CustomEvent<{ kind: "feed" | "sleep" | "diaper" | "mood" }>).detail.kind,
      );
    });
  }

  protected override disconnect(): void {
    window.clearInterval(this.checkinTimer);
    window.clearInterval(this.feedPoll);
    super.disconnect();
  }

  private renderHead(): void {
    const baby = store.baby;
    const date = moment().format("dddd D MMM");
    const title = this.querySelector<HTMLElement>('[data-slot="title"]');
    if (title) title.textContent = baby.name || t("common.baby");
    const sub = this.querySelector<HTMLElement>('[data-slot="sub"]');
    if (sub) {
      sub.textContent = `${baby.born ? ageStr(baby.born) : t("common.noBirthdayYet")} · ${date}`;
    }
  }

  private renderStats(): void {
    const stats = store.stats();
    appendSlot(
      this,
      "stats",
      stat(String(stats.feeds), t("today.stats.feeds")),
      stat(dur(stats.sleepMs), t("today.stats.slept")),
      stat(String(stats.diapers), t("today.stats.diapers")),
    );
  }

  private renderTiles(): void {
    const nextFeed = store.lastOf("feed");
    const feeding = store.runningFeed();
    const feedPaused = feeding?.paused_at != null;
    const nextDiaper = store.lastOf("diaper");
    const lastMood = store.lastOf("mood");
    const live = store.runningSleep();

    appendSlot(
      this,
      "tiles",
      tile({
        kind: "feed",
        title: feeding
          ? t(feedPaused ? "today.feed.paused" : "today.feed.running")
          : t("today.feed.title"),
        subtitle: feeding
          ? ""
          : nextFeed
            ? t("today.feed.last", { ago: ago(nextFeed.occurred_at) })
            : t("today.feed.empty"),
        icon: feeding ? "hourglass" : "milk",
        running: !!feeding,
        timerStart: feeding?.occurred_at,
        timerPausedAt: feeding?.paused_at ?? undefined,
        timerPausedMs: feeding?.paused_ms,
      }),
      tile({
        kind: "sleep",
        title: live ? t("today.sleep.wake") : t("today.sleep.title"),
        subtitle: live ? "" : t("today.sleep.tap"),
        icon: live ? "hourglass" : "moon",
        running: !!live,
        timerStart: live?.occurred_at,
      }),
      tile({
        kind: "diaper",
        title: t("today.diaper.title"),
        subtitle: nextDiaper
          ? t("today.diaper.last", { ago: ago(nextDiaper.occurred_at) })
          : t("today.diaper.empty"),
        icon: "droplet",
      }),
      tile({
        kind: "mood",
        title: t("today.mood.title"),
        subtitle: lastMood
          ? t("today.mood.last", { mood: entryTitle(lastMood), ago: ago(lastMood.occurred_at) })
          : t("today.mood.empty"),
        icon: "smile",
      }),
    );
  }

  private renderCheckin(): void {
    const card = this.querySelector<HTMLElement>('[data-slot="checkin"]');
    if (card) card.hidden = !store.moodDue();
  }

  private async onTile(kind: "feed" | "sleep" | "diaper" | "mood"): Promise<void> {
    if (kind === "feed") return ui.openSheet({ name: "feed" });
    if (kind === "diaper") return ui.openSheet({ name: "diaper" });
    if (kind === "mood") return ui.openSheet({ name: "mood" });
    if (store.runningSleep()) return ui.openSheet({ name: "sleep" });
    try {
      await store.log({ kind: "sleep", occurred_at: Date.now() });
    } catch (error) {
      window.alert(
        t("today.startSleepFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
}

function stat(value: string, label: string): LlStat {
  const element = new LlStat();
  element.setAttribute("value", value);
  element.setAttribute("label", label);
  return element;
}

function tile(options: {
  kind: "feed" | "sleep" | "diaper" | "mood";
  title: string;
  subtitle: string;
  icon: string;
  running?: boolean;
  timerStart?: number;
  timerPausedAt?: number;
  timerPausedMs?: number;
}): LlTile {
  const element = new LlTile();
  element.setAttribute("kind", options.kind);
  element.setAttribute("title", options.title);
  element.setAttribute("subtitle", options.subtitle);
  element.setAttribute("icon", options.icon);
  if (options.running) element.setAttribute("running", "");
  if (options.timerStart) element.setAttribute("timer-start", String(options.timerStart));
  if (options.timerPausedAt) {
    element.setAttribute("timer-paused-at", String(options.timerPausedAt));
  }
  if (options.timerPausedMs) {
    element.setAttribute("timer-paused-ms", String(options.timerPausedMs));
  }
  return element;
}

defineComponent("ll-today", LlToday);
