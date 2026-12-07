import { defineComponent } from "../../core/component";
import { closeButton, LLSheet } from "../../core/sheet";
import { ui } from "../../core/ui-store";
import { t } from "../../i18n";

/**
 * Add another child to the household, or join someone else's log.
 *
 * Opened from the child switcher (hold the Baby tab), which is where children
 * are both switched and added, so the Baby screen itself stays a profile page.
 * Adding makes the new child the one being shown (see `AppStore.addBaby`).
 */
export class LlAddBabySheet extends LLSheet {
  autofocusSelector = "ll-field[name='name'] input";

  private busy = false;

  protected template(): string {
    return `
      ${closeButton()}
      <h3>${t("addBabySheet.title")}</h3>
      <ll-field name="name" label="${t("addBabySheet.name")}" placeholder="${t("addBabySheet.namePlaceholder")}"></ll-field>
      <ll-field name="born" label="${t("addBabySheet.birthday")}" type="date"></ll-field>
      <p class="err" hidden></p>
      <button class="go" type="button" data-action="add">${t("addBabySheet.add")}</button>
      <div class="grp">${t("addBabySheet.orJoin")}</div>
      <button class="chip join-button" type="button" data-action="join">${t("addBabySheet.join")}</button>
    `;
  }

  protected subscribe(): void {
    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "close") this.close();
      if (action === "add") void this.add();
      if (action === "join") ui.openSheet({ name: "join" });
    });
  }

  private async add(): Promise<void> {
    if (this.busy) return;
    const name = this.field("name");
    if (!name) {
      this.error(t("addBabySheet.needsName"));
      return;
    }

    this.busy = true;
    this.error(null);
    try {
      await this.store.addBaby(name, this.field("born"));
      ui.toast("success", t("addBabySheet.added", { name }));
      this.close();
    } catch (error) {
      this.error(this.message(error));
      this.busy = false;
    }
  }
}

defineComponent("ll-add-baby-sheet", LlAddBabySheet);
