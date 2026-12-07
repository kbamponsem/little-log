import { defineComponent, LLComponent } from "../../core/component";
import { boolAttr, strAttr } from "../../core/dom";
import { esc } from "../../format";
import { ic } from "../../icons";
import { t } from "../../i18n";
import { LL } from "../../core/ui-store";
import "./ll-day-nav.css";

/**
 * `<ll-day-nav label="Today" sub="Tuesday, Dec 1 · 7 entries" can-next>`
 * — previous/next day. Emits `ll-day-change` with `{ delta }`; the screen
 * applies it to its cursor.
 */
export class LlDayNav extends LLComponent {
  static observedAttributes = ["label", "sub", "can-next"];

  protected template(): string {
    const canNext = boolAttr(this, "can-next");
    const sub = strAttr(this, "sub");
    return `
      <div class="daynav">
        <button class="chip day-btn" type="button" data-delta="-1" aria-label="${t("common.previousDay")}">${ic(
          "chevron-left",
          20,
        )}</button>
        <div class="day-center">
          <b>${esc(strAttr(this, "label"))}</b>
          ${sub ? `<small>${esc(sub)}</small>` : ""}
        </div>
        <button class="chip day-btn" type="button" data-delta="1" aria-label="${t("common.nextDay")}"${
          canNext ? "" : ' aria-disabled="true"'
        }>${ic("chevron-right", 20)}</button>
      </div>
    `;
  }

  protected mount(): void {
    for (const button of this.querySelectorAll<HTMLButtonElement>("[data-delta]")) {
      button.addEventListener("click", () => {
        const delta = Number(button.dataset.delta);
        if (delta > 0 && !boolAttr(this, "can-next")) return; // already on today
        this.emit(LL.dayChange, { delta });
      });
    }
  }

  attributeChangedCallback(): void {
    this.rerender();
  }
}

defineComponent("ll-day-nav", LlDayNav);
