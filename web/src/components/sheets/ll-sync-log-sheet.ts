import moment from "moment";
import { defineComponent } from "../../core/component";
import { copyText } from "../../core/clipboard";
import { closeButton, LLSheet } from "../../core/sheet";
import type { SyncLogEntry, SyncLogPeer } from "../../data/model";
import { t } from "../../i18n";
import "./ll-sync-log-sheet.css";

const TRIGGER_LABELS: Record<SyncLogEntry["trigger"], string> = {
  foreground: "syncLogSheet.trigger.foreground",
  background: "syncLogSheet.trigger.background",
  join: "syncLogSheet.trigger.join",
  rendezvous: "syncLogSheet.trigger.rendezvous",
};

/**
 * Recent sync rounds: what the schedule or an open/log-triggered round did.
 *
 * Deliberately reads the bounded file the native side writes instead of keeping
 * its own history. That means the sheet shows the same rounds whether they ran
 * in this process or in a WorkManager-started one.
 */
export class LlSyncLogSheet extends LLSheet {
  autofocusSelector = "[data-action='close']";
  private static readonly PAGE_SIZE = 5;

  private entries: SyncLogEntry[] = [];
  private loading = true;
  private loadError: string | null = null;
  private page = 0;

  protected template(): string {
    return `
      ${closeButton()}
      <h3>${t("syncLogSheet.title")}</h3>
      <p class="note">${t("syncLogSheet.note")}</p>
      <div class="sync-log" data-slot="log">${t("syncLogSheet.loading")}</div>
      <div class="sync-log-pager" data-slot="pager" hidden>
        <button class="chip" type="button" data-action="newer">${t("syncLogSheet.newer")}</button>
        <span data-slot="page"></span>
        <button class="chip" type="button" data-action="older">${t("syncLogSheet.older")}</button>
      </div>
      <div class="chips">
        <button class="chip" type="button" data-action="refresh">${t("syncLogSheet.refresh")}</button>
        <button class="chip" type="button" data-action="copy">${t("syncLogSheet.copy")}</button>
      </div>
    `;
  }

  protected mount(): void {
    void this.load();
  }

  protected subscribe(): void {
    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "close") this.close();
      if (action === "refresh") void this.load();
      if (action === "copy") void this.copy();
      if (action === "newer" && this.page > 0) {
        this.page -= 1;
        this.renderLog();
      }
      if (action === "older" && this.page + 1 < this.pageCount()) {
        this.page += 1;
        this.renderLog();
      }
    });
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.loadError = null;
    this.page = 0;
    this.renderLog();
    try {
      this.entries = await this.repo.syncLog();
    } catch (error) {
      this.loadError = this.message(error);
    }
    this.loading = false;
    this.renderLog();
  }

  private pageCount(): number {
    return Math.max(1, Math.ceil(this.entries.length / LlSyncLogSheet.PAGE_SIZE));
  }

  private renderLog(): void {
    const slot = this.querySelector<HTMLElement>('[data-slot="log"]');
    const pager = this.querySelector<HTMLElement>('[data-slot="pager"]');
    if (!slot) return;
    if (pager) pager.hidden = true;

    if (this.loading) {
      slot.textContent = t("syncLogSheet.loading");
      return;
    }
    if (this.loadError) {
      const line = document.createElement("p");
      line.className = "sync-log-error";
      line.textContent = this.loadError;
      slot.replaceChildren(line);
      return;
    }
    if (!this.entries.length) {
      const line = document.createElement("p");
      line.className = "note";
      line.textContent = t("syncLogSheet.empty");
      slot.replaceChildren(line);
      return;
    }

    this.page = Math.min(this.page, this.pageCount() - 1);
    const start = this.page * LlSyncLogSheet.PAGE_SIZE;
    const pageEntries = this.entries.slice(start, start + LlSyncLogSheet.PAGE_SIZE);
    slot.replaceChildren(...pageEntries.map((entry) => this.round(entry)));

    if (pager && this.entries.length > LlSyncLogSheet.PAGE_SIZE) {
      pager.hidden = false;
      const label = pager.querySelector<HTMLElement>('[data-slot="page"]');
      if (label) {
        label.textContent = t("syncLogSheet.page", {
          page: this.page + 1,
          pages: this.pageCount(),
          count: this.entries.length,
        });
      }
      const newer = pager.querySelector<HTMLButtonElement>("[data-action='newer']");
      const older = pager.querySelector<HTMLButtonElement>("[data-action='older']");
      if (newer) newer.disabled = this.page === 0;
      if (older) older.disabled = this.page + 1 >= this.pageCount();
    }
  }

  private round(entry: SyncLogEntry): HTMLElement {
    const article = document.createElement("article");
    article.className = `sync-log-entry${entry.error ? " is-error" : ""}`;

    const head = document.createElement("header");
    const trigger = document.createElement("b");
    trigger.textContent = t(TRIGGER_LABELS[entry.trigger] ?? entry.trigger);
    const at = document.createElement("time");
    at.dateTime = moment(entry.at).toISOString();
    at.textContent = this.when(entry.at);
    head.append(trigger, at);
    article.append(head);

    const meta = document.createElement("p");
    meta.className = "meta";
    const repeated =
      entry.count > 1 ? ` · ${t("syncLogSheet.repeated", { count: entry.count })}` : "";
    meta.textContent =
      t("syncLogSheet.meta", {
        received: entry.received,
        sent: entry.sent,
        peers: t("syncLogSheet.peer", { count: entry.peers.length }),
      }) + repeated;
    article.append(meta);

    if (entry.rejected > 0) {
      const rejected = document.createElement("p");
      rejected.className = "note";
      rejected.textContent = t("syncLogSheet.rejected", { count: entry.rejected });
      article.append(rejected);
    }

    if (entry.peers.length) {
      const list = document.createElement("ul");
      for (const peer of entry.peers) list.append(this.peer(peer));
      article.append(list);
    } else {
      const none = document.createElement("p");
      none.className = "note";
      none.textContent = t("syncLogSheet.noPeers");
      article.append(none);
    }
    if (entry.error) {
      const error = document.createElement("p");
      error.className = "error";
      error.textContent = entry.error;
      article.append(error);
    }
    return article;
  }

  private peer(peer: SyncLogPeer): HTMLElement {
    const row = document.createElement("li");
    row.className = peer.error ? "is-error" : "";

    const name = document.createElement("span");
    name.className = "peer-name";
    name.textContent = this.peerName(peer);

    const detail = document.createElement("span");
    detail.className = "peer-detail";
    detail.textContent = peer.error
      ? peer.error
      : t("syncLogSheet.peerMeta", { received: peer.received, sent: peer.sent });

    row.append(name, detail);
    return row;
  }

  private peerName(peer: SyncLogPeer): string {
    if (!peer.peer_id) return t("common.unknownDevice");
    return `${peer.peer_id.slice(0, 8)}…${peer.peer_id.slice(-4)}`;
  }

  private when(at: number): string {
    const then = moment(at);
    const day = then.isSame(moment(), "day") ? t("common.today") : then.format("D MMM");
    return `${day} ${then.format("LT")}`;
  }

  private asText(): string {
    const lines = [t("syncLogSheet.exportTitle"), ""];
    for (const entry of this.entries) {
      const repeated =
        entry.count > 1 ? ` · ${t("syncLogSheet.repeated", { count: entry.count })}` : "";
      const rejected =
        entry.rejected > 0 ? ` · ${t("syncLogSheet.rejected", { count: entry.rejected })}` : "";
      lines.push(
        `${moment(entry.at).format("YYYY-MM-DD HH:mm")} · ${t(TRIGGER_LABELS[entry.trigger])} · ` +
          t("syncLogSheet.peerMeta", { received: entry.received, sent: entry.sent }) +
          repeated +
          rejected,
      );
      for (const peer of entry.peers) {
        lines.push(
          `  ${this.peerName(peer)}: ${
            peer.error ??
            t("syncLogSheet.peerMeta", { received: peer.received, sent: peer.sent })
          }`,
        );
      }
      if (entry.error) lines.push(`  ${t("syncLogSheet.errorLine", { error: entry.error })}`);
    }
    return lines.join("\n");
  }

  private async copy(): Promise<void> {
    const button = this.querySelector<HTMLButtonElement>("[data-action='copy']");
    if (!button) return;
    const label = button.textContent;
    button.textContent = (await copyText(this.asText())) ? t("common.copied") : t("common.copyFailed");
    window.setTimeout(() => {
      button.textContent = label;
    }, 1600);
  }
}

defineComponent("ll-sync-log-sheet", LlSyncLogSheet);
