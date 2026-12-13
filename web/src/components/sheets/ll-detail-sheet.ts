import { defineComponent } from "../../core/component";
import { closeButton, LLSheet } from "../../core/sheet";
import type { AmountUnit, Entry } from "../../data/model";
import { entryDetail, entryTitle, esc, setT, tv } from "../../format";
import { repo } from "../../data/store";
import { t } from "../../i18n";
import type { LlAmountPicker } from "../ui/ll-amount-picker";
import "./ll-detail-sheet.css";

/** Edit or delete an existing entry. */
export class LlDetailSheet extends LLSheet {
  entryId = "";

  private amount = 0;
  private amountChanged = false;
  private unit: AmountUnit = "min";

  private entry(): Entry | undefined {
    return this.store.find(this.entryId);
  }

  protected template(): string {
    const entry = this.entry();
    if (!entry) return closeButton();
    const sleep = entry.kind === "sleep";
    const breast =
      entry.kind === "feed" &&
      (entry.feed_kind === "breast_left" || entry.feed_kind === "breast_right");
    const bottle = entry.kind === "feed" && entry.feed_kind === "bottle";
    // A completed feed's duration can be edited here; a running feed still
    // belongs to the stop button, not a past-event form.
    const withAmount = entry.ended_at !== null && (breast || bottle);
    const amountLabel = bottle ? t("feedSheet.amountMl") : t("detailSheet.duration");
    const kindTitle = sleep
      ? t("detailSheet.nap")
      : entry.kind === "feed"
        ? t("detailSheet.feeding")
        : entry.kind === "mood"
          ? t("detailSheet.mood")
          : t("detailSheet.diaper");
    const photo = entry.photo
      ? `<img class="bigph" data-eid="${esc(entry.id)}" alt="${t("detailSheet.photoAlt")}">`
      : "";
    const times = sleep
      ? `
        <div class="two">
          <ll-field name="from" label="${t("detailSheet.fellAsleep")}" type="time" value="${tv(entry.occurred_at)}"></ll-field>
          <ll-field name="to" label="${t("detailSheet.wokeUp")}" type="time" value="${tv(entry.ended_at ?? Date.now())}"></ll-field>
        </div>
      `
      : `<ll-field name="time" label="${t("detailSheet.time")}" type="time" value="${tv(entry.occurred_at)}"></ll-field>`;
    const amount = withAmount
      ? `
        <div class="grp">${amountLabel}</div>
        <ll-amount-picker data-role="picker"></ll-amount-picker>
      `
      : "";

    return `
      ${closeButton()}
      <h3>${kindTitle}</h3>
      ${photo}
      <p><b>${esc(entryTitle(entry))}</b><br>${esc(entryDetail(entry))}</p>
      ${times}
      ${amount}
      <ll-field name="note" label="${t("detailSheet.notes")}" multiline value="${esc(entry.note ?? "")}"></ll-field>
      <p class="err" hidden></p>
      <button class="go" type="button" data-action="save">${t("detailSheet.save")}</button>
      <button class="del" type="button" data-action="delete">${t("detailSheet.delete")}</button>
    `;
  }

  protected mount(): void {
    this.autofocusSelector = "input[type=time]";
    const entry = this.entry();
    if (entry?.photo) void repo.fillPhotos(this);
    if (!entry || entry.kind !== "feed" || entry.ended_at === null) return;

    const bottle = entry.feed_kind === "bottle";
    const breast =
      entry.feed_kind === "breast_left" || entry.feed_kind === "breast_right";
    if (!bottle && !breast) return;

    this.unit = bottle ? "ml" : "min";
    this.amount = bottle ? (entry.amount ?? 0) : feedMinutes(entry);
    this.amountChanged = false;
    const picker = this.querySelector<LlAmountPicker>('[data-role="picker"]');
    picker?.configure(this.amount, this.unit);
    picker?.addEventListener("ll-step", (event) => {
      this.amount = (event as CustomEvent<{ value: number }>).detail.value;
      this.amountChanged = true;
    });
  }

  protected subscribe(): void {
    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "close") this.close();
      if (action === "save") void this.save();
      if (action === "delete") void this.removeEntry();
    });
  }

  private async save(): Promise<void> {
    const entry = this.entry();
    if (!entry) return this.close();
    this.error(null);

    const note = this.field("note");
    const updated: Entry = { ...entry, note: note || null, updated_at: Date.now() };

    if (entry.kind === "sleep") {
      const started = setT(entry.occurred_at, this.field("from") || tv(entry.occurred_at));
      let ended = setT(entry.ended_at ?? Date.now(), this.field("to") || tv(Date.now()));
      if (ended <= started) ended += 24 * 60 * 60 * 1000;
      updated.occurred_at = started;
      updated.ended_at = ended;
    } else {
      const occurred = setT(entry.occurred_at, this.field("time") || tv(entry.occurred_at));
      updated.occurred_at = occurred;

      if (entry.kind === "feed") {
        const breast =
          entry.feed_kind === "breast_left" || entry.feed_kind === "breast_right";
        const bottle = entry.feed_kind === "bottle";
        // Keep the old length when only the start changes. A breast feed's
        // duration is the minute picker, which is also its amount; a bottle
        // has no duration picker but may still have been timed live.
        if (entry.ended_at !== null) {
          const length = Math.max(0, entry.ended_at - entry.occurred_at);
          updated.ended_at = occurred + length;
        }
        if (breast && entry.ended_at !== null) {
          if (this.amountChanged || entry.amount != null) {
            // The picker holds feeding minutes, so the wall-clock end has to
            // leave room for any paused time the feed already carries.
            updated.ended_at = Math.min(
              occurred + this.amount * 60_000 + entry.paused_ms,
              Date.now(),
            );
            updated.amount = this.amount;
            updated.amount_unit = "min";
          }
        } else if (bottle && entry.ended_at !== null) {
          if (this.amountChanged || entry.amount != null) {
            updated.amount = this.amount;
            updated.amount_unit = "ml";
          }
        }
      }
    }

    try {
      await this.store.saveEntry(updated);
      this.close();
    } catch (error) {
      this.error(this.message(error));
    }
  }

  private async removeEntry(): Promise<void> {
    try {
      await this.store.deleteEntry(this.entryId);
      this.close();
    } catch (error) {
      this.error(this.message(error));
    }
  }
}

/** The minutes a completed breast feed stands for, from its amount or length. */
function feedMinutes(entry: Entry): number {
  if (entry.amount != null) return entry.amount;
  if (entry.ended_at !== null) {
    return Math.max(
      0,
      Math.round((entry.ended_at - entry.occurred_at - entry.paused_ms) / 60_000),
    );
  }
  return 0;
}

defineComponent("ll-detail-sheet", LlDetailSheet);
