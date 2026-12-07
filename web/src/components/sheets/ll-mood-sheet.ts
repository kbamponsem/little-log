import { defineComponent } from "../../core/component";
import { closeButton, LLSheet } from "../../core/sheet";
import { MOODS } from "../../data/model";
import type { Mood } from "../../data/model";
import { capNow, setT, tv } from "../../format";
import { t } from "../../i18n";
import type { LlChipGroup } from "../ui/ll-chip-group";

/** Log how the baby felt overall during the day. */
export class LlMoodSheet extends LLSheet {
  private mood: Mood | null = null;

  protected template(): string {
    return `
      ${closeButton()}
      <h3>${t("moodSheet.title")}</h3>
      <p class="note">${t("moodSheet.note")}</p>
      <div class="grp">${t("moodSheet.label")}</div>
      <ll-chip-group data-role="mood"></ll-chip-group>
      <ll-field name="when" label="${t("moodSheet.when")}" type="time" value="${tv(Date.now())}"></ll-field>
      <ll-field name="note" label="${t("moodSheet.notes")}" multiline placeholder="${t("moodSheet.notePlaceholder")}"></ll-field>
      <p class="err" hidden></p>
      <button class="go" type="button" data-action="save">${t("moodSheet.save")}</button>
    `;
  }

  protected mount(): void {
    this.querySelector<LlChipGroup>('[data-role="mood"]')?.configure({
      options: MOODS,
      value: null,
      variant: "mood",
    });
  }

  protected subscribe(): void {
    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "close") this.close();
      if (action === "save") void this.save();
    });

    this.addEventListener("ll-change", (event) => {
      if ((event.target as HTMLElement).dataset.role === "mood") {
        this.mood = (event as CustomEvent<{ value: string | null }>).detail.value as Mood | null;
      }
    });
  }

  private async save(): Promise<void> {
    this.error(null);
    if (!this.mood) {
      this.error(t("moodSheet.pick"));
      return;
    }

    const when = this.field("when") || tv(Date.now());
    const note = this.field("note");

    try {
      await this.store.log({
        kind: "mood",
        occurred_at: capNow(setT(Date.now(), when)),
        mood: this.mood,
        note: note || null,
      });
      this.close();
    } catch (error) {
      this.error(this.message(error));
    }
  }
}

defineComponent("ll-mood-sheet", LlMoodSheet);
