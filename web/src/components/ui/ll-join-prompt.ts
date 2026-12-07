import { defineComponent, LLComponent } from "../../core/component";
import { ui } from "../../core/ui-store";
import { store } from "../../data/store";
import type { Role } from "../../data/model";
import { t } from "../../i18n";
import "./ll-join-prompt.css";

/** How a role reads in the prompt's sentence. */
function rolePhrase(role: Role): string {
  switch (role) {
    case "owner":
      return t("joinPrompt.roleOwner");
    case "co_parent":
      return t("joinPrompt.roleCoParent");
    case "caregiver":
      return t("joinPrompt.roleCaregiver");
  }
}

/**
 * The blocking prompt for a device waiting to be let into the log.
 *
 * Join requests are written to SQLite by the sync listener rather than through
 * the store, so `ll-app` polls for them and puts the first pending one in
 * `ui.joinPrompt`; this component only presents it. It is deliberately not a
 * bottom sheet: a request must not be lost behind whichever sheet is open, and
 * letting a device in is a decision that has to be made before it goes away.
 */
export class LlJoinPrompt extends LLComponent {
  private busy = false;
  private shownDevice: string | null = null;

  protected template(): string {
    return `
      <div class="join-prompt" data-role="prompt" hidden>
        <div class="join-prompt-card" role="alertdialog" aria-modal="true" aria-labelledby="join-prompt-title">
          <h2 id="join-prompt-title">${t("joinPrompt.title")}</h2>
          <p class="join-prompt-who" data-slot="who"></p>
          <p class="note">${t("joinPrompt.note")}</p>
          <p class="err" data-slot="error" hidden></p>
          <button class="go" type="button" data-action="accept">${t("joinPrompt.accept")}</button>
          <button class="del" type="button" data-action="decline">${t("joinPrompt.decline")}</button>
        </div>
      </div>
    `;
  }

  protected mount(): void {
    this.sync();
  }

  protected subscribe(): void {
    this.watch(ui, () => this.sync());
    this.watchLanguage();
    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "accept") void this.resolve(true);
      if (action === "decline") void this.resolve(false);
    });
  }

  private sync(): void {
    const request = ui.joinPrompt;
    const wrapper = this.querySelector<HTMLElement>("[data-role='prompt']");
    if (!wrapper) return;
    wrapper.hidden = !request;
    if (!request) {
      this.shownDevice = null;
      return;
    }

    const who = this.querySelector<HTMLElement>("[data-slot='who']");
    if (who) {
      who.textContent = t("joinPrompt.who", {
        device: request.device.slice(0, 8),
        child: store.baby.name || t("joinPrompt.thisChild"),
        role: rolePhrase(request.role),
      });
    }

    // Move focus once per request, not on every unrelated UI change.
    if (this.shownDevice !== request.device) {
      this.shownDevice = request.device;
      this.querySelector<HTMLButtonElement>("[data-action='accept']")?.focus();
    }
  }

  private async resolve(accept: boolean): Promise<void> {
    const request = ui.joinPrompt;
    if (!request || this.busy) return;

    this.busy = true;
    const error = this.querySelector<HTMLElement>("[data-slot='error']");
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }

    try {
      await store.repo.resolveJoin(request.device, accept);
      ui.toast(
        "success",
        accept ? t("joinPrompt.accepted") : t("joinPrompt.declined"),
      );
      ui.setJoinPrompt(null);
    } catch (cause) {
      if (error) {
        error.hidden = false;
        error.textContent = cause instanceof Error ? cause.message : String(cause);
      }
    } finally {
      this.busy = false;
    }
  }
}

defineComponent("ll-join-prompt", LlJoinPrompt);
