import { closeButton, LLSheet } from "../../core/sheet";
import type { LlChipGroup } from "../ui/ll-chip-group";
import type { LlAmountPicker } from "../ui/ll-amount-picker";
import { defineComponent } from "../../core/component";
import { capNow, clock, elapsedMs, setT, tv } from "../../format";
import { finishFeed, oppositeBreastSide } from "../../data/feed-time";
import { FEED_KINDS, labelOf } from "../../data/model";
import type { AmountUnit, Entry, FeedKind } from "../../data/model";
import { t } from "../../i18n";
import "./ll-feed-sheet.css";

/** Start, stop or log a feed. Breast left is the default, as in the prototype. */
export class LlFeedSheet extends LLSheet {
  private feedKind: FeedKind = "breast_left";
  private amount = 10;
  private unit: AmountUnit = "min";
  private picker: LlAmountPicker | null = null;
  private label: HTMLElement | null = null;
  private tick = 0;
  /** The running feed this sheet was opened on, or null for the log form. */
  private liveId: string | null = null;
  /** Internal side switch changes the running id; don't close the sheet on it. */
  private switchingSide = false;

  protected template(): string {
    const live = this.store.runningFeed();
    if (live) {
      const paused = live.paused_at !== null;
      const canSwitch = !paused && oppositeBreastSide(live.feed_kind) !== null;
      return `
        ${closeButton()}
        <h3>${t("feedSheet.title")}</h3>
        <p class="feed-live">
          ${labelOf(FEED_KINDS, live.feed_kind)} ·
          ${paused ? `${t("feedSheet.paused")} ` : ""}<span data-slot="elapsed">${clock(elapsedMs(live))}</span>
        </p>
        <p class="err" hidden></p>
        <div class="feed-actions">
          <button class="go" type="button" data-action="stop">${t("feedSheet.stop")}</button>
          <button class="feed-secondary" type="button" data-action="${paused ? "resume" : "pause"}">
            ${t(paused ? "feedSheet.resume" : "feedSheet.pause")}
          </button>
          ${
            canSwitch
              ? `<button class="feed-secondary" type="button" data-action="switch-side">${t("feedSheet.switchSide")}</button>`
              : ""
          }
        </div>
      `;
    }

    return `
      ${closeButton()}
      <h3>${t("feedSheet.title")}</h3>
      <div class="grp">${t("feedSheet.whatKind")}</div>
      <ll-chip-group data-role="kinds"></ll-chip-group>
      <div class="grp" data-slot="amount-label">${t("feedSheet.minutes")}</div>
      <ll-amount-picker data-role="picker"></ll-amount-picker>
      <ll-field name="when" label="${t("feedSheet.when")}" type="time" value="${tv(Date.now())}"></ll-field>
      <ll-field name="note" label="${t("feedSheet.notes")}" multiline placeholder="${t("feedSheet.notePlaceholder")}"></ll-field>
      <p class="err" hidden></p>
      <div class="feed-actions">
        <button class="go" type="button" data-action="start">${t("feedSheet.start")}</button>
        <button class="feed-secondary" type="button" data-action="save">${t("feedSheet.logNow")}</button>
      </div>
    `;
  }

  protected mount(): void {
    // `render()` reuses the element, so stop any clock started by the previous
    // view before deciding whether the new one ticks.
    window.clearInterval(this.tick);
    this.tick = 0;

    const live = this.store.runningFeed();
    this.liveId = live?.id ?? null;
    if (live) {
      // The sheet can stay open on a running feed, so keep the elapsed time
      // honest. A paused feed has already stopped, so its clock stays put.
      if (live.paused_at === null) {
        this.tick = window.setInterval(() => {
          const slot = this.querySelector<HTMLElement>('[data-slot="elapsed"]');
          if (slot) slot.textContent = clock(elapsedMs(live));
        }, 1000);
      }
      return;
    }

    this.picker = this.querySelector<LlAmountPicker>('[data-role="picker"]');
    this.label = this.querySelector<HTMLElement>('[data-slot="amount-label"]');

    this.querySelector<LlChipGroup>('[data-role="kinds"]')?.configure({
      options: FEED_KINDS,
      value: this.feedKind,
      variant: "card",
      // Feed kinds are a required single choice — no tap-to-clear.
      toggle: false,
    });

    this.picker?.addEventListener("ll-step", (event) => {
      this.amount = (event as CustomEvent<{ value: number }>).detail.value;
    });

    this.applyKind();
  }

  protected override disconnect(): void {
    window.clearInterval(this.tick);
    super.disconnect();
  }

  protected subscribe(): void {
    // A live sheet follows the feed: pause/resume from the notification must
    // repaint it, and a stop elsewhere closes it. The idle form is left alone
    // so an unrelated store change cannot wipe what the parent is typing.
    this.watch(this.store, () => {
      if (this.liveId === null || this.switchingSide) return;
      const live = this.store.runningFeed();
      if (!live || live.id !== this.liveId) {
        this.close();
        return;
      }
      this.render();
    });

    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "close") this.close();
      if (action === "save") void this.save();
      if (action === "start") void this.start();
      if (action === "stop") void this.stop();
      if (action === "pause") void this.pause();
      if (action === "resume") void this.resume();
      if (action === "switch-side") void this.switchSide();
    });

    this.addEventListener("ll-change", (event) => {
      this.feedKind = (event as CustomEvent<{ value: FeedKind }>).detail.value;
      this.applyKind();
    });
  }

  /** Show/hide the picker and keep its unit in sync with the feed kind. */
  private applyKind(): void {
    const bottle = this.feedKind === "bottle";
    const breast = this.feedKind === "breast_left" || this.feedKind === "breast_right";
    const withAmount = bottle || breast;

    if (bottle && this.unit !== "ml") {
      this.unit = "ml";
      this.amount = 90;
    } else if (breast && this.unit !== "min") {
      this.unit = "min";
      this.amount = 10;
    }

    if (this.label) {
      this.label.hidden = !withAmount;
      this.label.textContent = bottle ? t("feedSheet.amountMl") : t("feedSheet.minutes");
    }
    if (this.picker) {
      this.picker.hidden = !withAmount;
      this.picker.configure(this.amount, this.unit);
    }
  }

  /** Start a feed now. The end time, and therefore the duration, comes later. */
  private async start(): Promise<void> {
    this.error(null);
    if (this.store.runningFeed()) {
      this.error(t("feedSheet.alreadyRunning"));
      return;
    }

    try {
      await this.store.log({
        kind: "feed",
        occurred_at: Date.now(),
        feed_kind: this.feedKind,
        note: this.field("note") || null,
      });
      this.close();
    } catch (error) {
      this.error(this.message(error));
    }
  }

  /** Stop the running feed; its duration excludes any paused intervals. */
  private async stop(): Promise<void> {
    this.error(null);
    const live = this.store.runningFeed();
    if (!live) {
      this.close();
      return;
    }

    try {
      const stopped = finishFeed(live, capNow(Date.now()));
      await this.store.saveEntry(stopped);
      this.close();
    } catch (error) {
      this.error(this.message(error));
    }
  }

  /** Stop the clock without ending the session. */
  private async pause(): Promise<void> {
    this.error(null);
    const live = this.store.runningFeed();
    if (!live || live.paused_at !== null) return;

    try {
      await this.store.saveEntry({ ...live, paused_at: Date.now(), updated_at: Date.now() });
    } catch (error) {
      this.error(this.message(error));
    }
  }

  /** Switch a running breast feed to the other side, keeping the sheet open. */
  private async switchSide(): Promise<void> {
    this.error(null);
    this.switchingSide = true;
    try {
      const started = await this.store.switchFeedSide();
      this.switchingSide = false;
      if (!started) return;
      this.liveId = started.id;
      this.render();
    } catch (error) {
      this.switchingSide = false;
      this.error(this.message(error));
      if (!this.store.runningFeed()) this.close();
    }
  }

  /** Start counting again, keeping the completed pause in the duration. */
  private async resume(): Promise<void> {
    this.error(null);
    const live = this.store.runningFeed();
    if (!live || live.paused_at === null) return;

    try {
      const now = Date.now();
      const resumed: Entry = {
        ...live,
        paused_at: null,
        paused_ms: live.paused_ms + Math.max(0, now - live.paused_at),
        updated_at: now,
      };
      await this.store.saveEntry(resumed);
    } catch (error) {
      this.error(this.message(error));
    }
  }

  private async save(): Promise<void> {
    this.error(null);
    const when = this.field("when") || tv(Date.now());
    const note = this.field("note");
    const bottle = this.feedKind === "bottle";
    const breast = this.feedKind === "breast_left" || this.feedKind === "breast_right";
    const withAmount = bottle || breast;

    // A completed feed needs an end time: without one the session is still
    // running and the Today tile starts a timer. Breast feeds carry their
    // length in minutes; millilitre feeds have no duration to recover, so they
    // end when they were logged.
    const occurred = capNow(setT(Date.now(), when));
    const minutes = withAmount && this.unit === "min" ? this.amount : 0;
    const ended = Math.min(occurred + minutes * 60_000, Date.now());

    try {
      await this.store.log({
        kind: "feed",
        occurred_at: occurred,
        ended_at: ended,
        feed_kind: this.feedKind,
        amount: withAmount ? this.amount : null,
        amount_unit: withAmount ? this.unit : null,
        note: note || null,
      });
      this.close();
    } catch (error) {
      this.error(this.message(error));
    }
  }
}

defineComponent("ll-feed-sheet", LlFeedSheet);
