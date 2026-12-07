import moment from "moment";
import { defineComponent, LLComponent } from "../../core/component";
import { $ } from "../../core/dom";
import { repo } from "../../data/store";
import { LL } from "../../core/ui-store";
import type { Entry } from "../../data/model";
import { esc } from "../../format";
import { ic } from "../../icons";
import { t } from "../../i18n";
import "./ll-photo-grid.css";

/** A 3-up gallery of every entry with a photo. Taps emit `ll-open-entry`. */
export class LlPhotoGrid extends LLComponent {
  private entries: Entry[] = [];
  private emptyMessage = "";

  setEntries(entries: Entry[], emptyMessage?: string): void {
    this.entries = entries;
    if (emptyMessage !== undefined) this.emptyMessage = emptyMessage;
    this.render();
  }

  protected template(): string {
    if (!this.entries.length) {
      return `
        <div class="photo-empty">
          <span class="photo-empty-icon">${ic("camera", 22)}</span>
          <p class="empty">${esc(this.emptyMessage || t("list.noPhotos"))}</p>
        </div>
      `;
    }
    return `<div class="grid"></div>`;
  }

  protected mount(): void {
    const grid = $(".grid", this);
    if (!grid) return;

    for (const entry of this.entries) {
      const button = document.createElement("button");
      button.className = "ph";
      button.type = "button";
      button.dataset.id = entry.id;
      const label = moment(entry.occurred_at).format("LT");
      const alt = esc(t("common.photoFrom", { time: label }));
      button.innerHTML = `<img data-eid="${esc(entry.id)}" alt="${alt}" loading="lazy"><small>${esc(label)}</small>`;
      button.addEventListener("click", () => this.emit(LL.openEntry, { id: entry.id }));
      grid.append(button);
    }

    void repo.fillPhotos(this);
  }
}

defineComponent("ll-photo-grid", LlPhotoGrid);
