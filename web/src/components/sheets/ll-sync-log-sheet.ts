import moment from "moment";
import { defineComponent } from "../../core/component";
import { copyText } from "../../core/clipboard";
import { LLSheet } from "../../core/sheet";
import type { SyncLogEntry, SyncLogPeer } from "../../data/model";
import "./ll-sync-log-sheet.css";

const TRIGGER_LABELS: Record<SyncLogEntry["trigger"], string> = {
  foreground: "Foreground",
  background: "Background",
  join: "Join",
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
      <button class="x" type="button" data-action="close" aria-label="Close">×</button>
      <h3>Sync log</h3>
      <p class="note">Recent rounds on this device, newest first. Background rounds are the Android schedule; foreground rounds run when the app opens, after you log something, or from Sync now.</p>
      <div class="sync-log" data-slot="log">Loading…</div>
      <div class="sync-log-pager" data-slot="pager" hidden>
        <button class="chip" type="button" data-action="newer">Newer</button>
        <span data-slot="page"></span>
        <button class="chip" type="button" data-action="older">Older</button>
      </div>
      <div class="chips">
        <button class="chip" type="button" data-action="refresh">Refresh</button>
        <button class="chip" type="button" data-action="copy">Copy</button>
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
      slot.textContent = "Loading…";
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
      line.textContent =
        "No sync rounds logged yet. Tap Sync now, or wait for the background schedule.";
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
        label.textContent = `Page ${this.page + 1} of ${this.pageCount()} · ${this.entries.length} rounds`;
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
    trigger.textContent = TRIGGER_LABELS[entry.trigger] ?? entry.trigger;
    const at = document.createElement("time");
    at.dateTime = moment(entry.at).toISOString();
    at.textContent = this.when(entry.at);
    head.append(trigger, at);
    article.append(head);

    const meta = document.createElement("p");
    meta.className = "meta";
    meta.textContent = `${entry.received} in · ${entry.sent} out · ${entry.peers.length} ${
      entry.peers.length === 1 ? "peer" : "peers"
    }`;
    article.append(meta);

    if (entry.peers.length) {
      const list = document.createElement("ul");
      for (const peer of entry.peers) list.append(this.peer(peer));
      article.append(list);
    } else {
      const none = document.createElement("p");
      none.className = "note";
      none.textContent = "No peers to dial.";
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
      : `${peer.received} in · ${peer.sent} out`;

    row.append(name, detail);
    return row;
  }

  private peerName(peer: SyncLogPeer): string {
    if (!peer.peer_id) return "Unknown device";
    return `${peer.peer_id.slice(0, 8)}…${peer.peer_id.slice(-4)}`;
  }

  private when(at: number): string {
    const then = moment(at);
    const day = then.isSame(moment(), "day") ? "Today" : then.format("MMM D");
    return `${day} ${then.format("h:mm A")}`;
  }

  private asText(): string {
    const lines = ["Little Log sync log", ""];
    for (const entry of this.entries) {
      lines.push(
        `${moment(entry.at).format("YYYY-MM-DD HH:mm")} · ${TRIGGER_LABELS[entry.trigger]} · ` +
          `${entry.received} in, ${entry.sent} out`,
      );
      for (const peer of entry.peers) {
        lines.push(
          `  ${this.peerName(peer)}: ${peer.error ?? `${peer.received} in, ${peer.sent} out`}`,
        );
      }
      if (entry.error) lines.push(`  Error: ${entry.error}`);
    }
    return lines.join("\n");
  }

  private async copy(): Promise<void> {
    const button = this.querySelector<HTMLButtonElement>("[data-action='copy']");
    if (!button) return;
    const label = button.textContent;
    button.textContent = (await copyText(this.asText())) ? "Copied ✓" : "Copy failed";
    window.setTimeout(() => {
      button.textContent = label;
    }, 1600);
  }
}

defineComponent("ll-sync-log-sheet", LlSyncLogSheet);
