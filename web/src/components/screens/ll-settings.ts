import moment from "moment";
import { defineComponent, LLComponent } from "../../core/component";
import { copyText } from "../../core/clipboard";
import { ui } from "../../core/ui-store";
import type { InviteRole } from "../../core/ui-store";
import type {
  Caregiver,
  FeedingMethod,
  JoinRequest,
  MoodSchedule,
  RendezvousSettings,
  SyncPeer,
  SyncStatus,
  Theme,
} from "../../data/model";
import { FEEDING_METHODS, INVITE_ROLES, THEMES } from "../../data/model";
import { store } from "../../data/store";
import { ic } from "../../icons";
import { LANGUAGES, currentLanguage, setLanguage, t } from "../../i18n";
import type { Language } from "../../i18n";
import { LlCaregiverRow } from "../ui/ll-caregiver-row";
import type { LlChipGroup } from "../ui/ll-chip-group";
import "./ll-settings.css";

/** "just now", "3m ago", … for the sync card. */
/** Avoid reconfiguring the chip groups on every two-second poll. */
function sameRendezvous(
  current: RendezvousSettings | null,
  next: RendezvousSettings,
): boolean {
  return (
    current !== null &&
    current.supported === next.supported &&
    current.enabled === next.enabled &&
    current.intervalMinutes === next.intervalMinutes &&
    current.exactAlarmAllowed === next.exactAlarmAllowed &&
    current.nextAt === next.nextAt
  );
}

function ago(at: number | null): string {
  if (!at) return t("settings.ago.never");
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 10) return t("settings.ago.justNow");
  if (seconds < 60) return t("settings.ago.seconds", { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("settings.ago.minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("settings.ago.hours", { count: hours });
  return t("settings.ago.days", { count: Math.round(hours / 24) });
}

/**
 * Settings: everything about *this device* and the household it shares with,
 * rather than about the child being logged.
 *
 * The device key, the appearance preference and the note about recovery used to
 * live on the Baby screen, where they sat beside the child's name and birthday
 * as though they belonged to it. Sharing moved here for the same reason: an
 * invite code belongs to the whole log, not to one child's profile.
 */
export class LlSettings extends LLComponent {
  private idRevealed = false;
  private caregivers: Caregiver[] | null = null;
  /** Devices asking to be let in; refreshed with the caregivers. */
  private joins: JoinRequest[] | null = null;
  private joinPoll = 0;
  private syncInfo: SyncStatus | null = null;
  private syncPoll = 0;
  private syncing = false;
  /** The peer whose Remove button is waiting for a second tap. */
  private removing: string | null = null;
  private rendezvous: RendezvousSettings | null = null;

  protected template(): string {
    return `
      <div class="settings">
        <header class="settings-head">
          <button class="back" type="button" data-action="close" aria-label="${t("common.back")}">
            ${ic("chevron-left", 24)}
          </button>
          <h1>${t("settings.title")}</h1>
        </header>

        <ll-card class="card" heading="${t("settings.sharing")}">
          <div data-slot="joins"></div>
          <div data-slot="caregivers"></div>
          <div class="grp">${t("settings.inviteSomeone")}</div>
          <ll-chip-group data-role="invite-role"></ll-chip-group>
          <button class="chip invite-button" type="button" data-action="invite">${t("settings.showInvite")}</button>
          <p class="note">${t("settings.sharingNote")}</p>
          <div class="grp">${t("settings.orJoin")}</div>
          <button class="chip join-button" type="button" data-action="join">${t("settings.joinWithCode")}</button>
        </ll-card>

        <ll-card class="card" heading="${t("settings.sync")}">
          <p class="sync-line" data-slot="sync-status">${t("settings.notSyncedYet")}</p>
          <div class="chips">
            <button class="chip" type="button" data-action="sync">${t("settings.syncNow")}</button>
            <button class="chip" type="button" data-action="sync-log">${t("settings.viewLog")}</button>
          </div>
          <div data-slot="peers"></div>
          <p class="note">${t("settings.syncNote")}</p>
        </ll-card>

        <ll-card class="card" data-slot="rendezvous-card" heading="${t("settings.backgroundSync")}">
          <div class="grp">${t("settings.rendezvousToggle")}</div>
          <ll-chip-group data-role="rendezvous"></ll-chip-group>
          <div data-slot="rendezvous-interval" hidden>
            <div class="grp">${t("settings.rendezvousEvery")}</div>
            <ll-chip-group data-role="rendezvous-interval"></ll-chip-group>
          </div>
          <p class="note" data-slot="rendezvous-status"></p>
          <p class="note" data-slot="rendezvous-warning" hidden></p>
          <button class="chip" type="button" data-action="exact-alarm" hidden>${t("settings.allowExactAlarms")}</button>
          <p class="note">${t("settings.rendezvousNote")}</p>
        </ll-card>

        <ll-card class="card" heading="${t("settings.dailyCheckin")}">
          <div class="grp">${t("settings.moodReminder")}</div>
          <ll-chip-group data-role="mood-schedule"></ll-chip-group>
          <ll-field name="mood-time" label="${t("settings.checkInAt")}" type="time" value="${timeValue(store.moodSchedule.minute)}"></ll-field>
          <p class="note">${t("settings.moodNote")}</p>
        </ll-card>

        <ll-card class="card" heading="${t("settings.feeding")}">
          <div class="grp">${t("settings.feedingMethod")}</div>
          <ll-chip-group data-role="feeding-method"></ll-chip-group>
          <p class="note">${t("settings.feedingNote")}</p>
        </ll-card>

        <ll-card class="card" heading="${t("settings.thisDevice")}">
          <div class="kv">
            <span class="label">${t("settings.deviceId")}</span>
            <code class="device-id" data-role="device-id"></code>
          </div>
          <div class="chips">
            <button class="chip" type="button" data-action="reveal-id">${t("settings.show")}</button>
            <button class="chip" type="button" data-action="copy-id">${t("common.copy")}</button>
          </div>
          <div class="grp">${t("settings.appearance")}</div>
          <ll-chip-group data-role="theme"></ll-chip-group>
          <div class="grp">${t("settings.language")}</div>
          <ll-chip-group data-role="language"></ll-chip-group>
          <p class="note">${t("settings.deviceNote")}</p>
        </ll-card>
      </div>
    `;
  }

  protected mount(): void {
    this.querySelector<LlChipGroup>('[data-role="theme"]')?.configure({
      options: THEMES,
      value: store.theme,
      toggle: false,
    });
    this.querySelector<LlChipGroup>('[data-role="invite-role"]')?.configure({
      options: INVITE_ROLES,
      value: ui.inviteRole,
      toggle: false,
    });
    this.querySelector<LlChipGroup>('[data-role="language"]')?.configure({
      options: LANGUAGES,
      value: currentLanguage(),
      toggle: false,
      translate: false,
    });
    this.querySelector<LlChipGroup>('[data-role="mood-schedule"]')?.configure({
      options: [
        { id: "off", label: "common.off" },
        { id: "on", label: "common.on" },
      ],
      value: store.moodSchedule.enabled ? "on" : "off",
      toggle: false,
    });
    this.querySelector<LlChipGroup>('[data-role="feeding-method"]')?.configure({
      options: FEEDING_METHODS,
      value: store.feedingMethod,
      toggle: false,
    });
    this.applyMoodSchedule();
    this.renderDevice();
    this.renderCaregivers();
    this.renderJoins();
    this.renderSync();
    // Hidden until the platform reports whether it has a rendezvous schedule.
    this.renderRendezvous();
  }

  protected subscribe(): void {
    this.watch(store);
    this.watchLanguage();
    void this.loadCaregivers();
    void this.refreshSync();
    void this.refreshRendezvous();

    // Join requests are written to the database by the sync listener, not
    // through the store, so nothing here would notice one arriving. While
    // Settings is the view on show, re-read them so a waiting device can
    // actually be let in.
    this.joinPoll = window.setInterval(() => {
      if (!this.hidden && ui.overlay === "settings") void this.refreshJoins();
    }, 3000);

    // Sync progress lives in the Rust service; poll it while this view is up.
    this.syncPoll = window.setInterval(() => {
      if (!this.hidden && ui.overlay === "settings") {
        void this.refreshSync();
        // Picks up the exact-alarm permission after the user returns from
        // Android's settings screen, and the next slot after a round.
        void this.refreshRendezvous();
      }
    }, 2000);

    this.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset
        .action;
      if (action === "close") ui.closeOverlay();
      if (action === "invite") ui.openSheet({ name: "invite" });
      if (action === "join") ui.openSheet({ name: "join" });
      if (action === "sync") void this.forceSync();
      if (action === "sync-log") ui.openSheet({ name: "sync-log" });
      if (action === "exact-alarm") void this.openExactAlarms();
      if (action === "reveal-id") {
        this.idRevealed = !this.idRevealed;
        this.renderDevice();
      }
      if (action === "copy-id") void this.copyId(event);
      const join = (event.target as HTMLElement).closest<HTMLElement>("[data-join]");
      if (join?.dataset.join) void this.resolveJoin(join.dataset.join, join.dataset.accept === "true");
      const peer = (event.target as HTMLElement).closest<HTMLElement>("[data-remove-peer]");
      if (peer?.dataset.removePeer) void this.removePeer(peer.dataset.removePeer);
    });

    this.addEventListener("ll-change", (event) => {
      const role = (event.target as HTMLElement).dataset.role;
      const value = (event as CustomEvent<{ value: string | null }>).detail.value;
      if (role === "theme" && value) void store.saveTheme(value as Theme);
      if (role === "language" && value) void setLanguage(value as Language);
      if (role === "invite-role" && value) ui.setInviteRole(value as InviteRole);
      if (role === "mood-schedule") {
        void this.saveMoodSchedule({ ...store.moodSchedule, enabled: value === "on" });
      }
      if (role === "feeding-method" && value) {
        void this.saveFeedingMethod(value as FeedingMethod);
      }
      if (role === "rendezvous" && value) {
        void this.saveRendezvous(value === "on", this.rendezvous?.intervalMinutes ?? 15);
      }
      if (role === "rendezvous-interval" && value) {
        void this.saveRendezvous(true, Number(value));
      }
    });

    this.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name !== "mood-time") return;
      const minute = parseTime(input.value);
      if (minute !== null) void this.saveMoodSchedule({ ...store.moodSchedule, minute });
    });
  }

  protected override disconnect(): void {
    window.clearInterval(this.joinPoll);
    window.clearInterval(this.syncPoll);
    super.disconnect();
  }

  private applyMoodSchedule(): void {
    const input = this.querySelector<HTMLInputElement>('input[name="mood-time"]');
    if (input) input.disabled = !store.moodSchedule.enabled;
  }

  private async saveMoodSchedule(schedule: MoodSchedule): Promise<void> {
    try {
      await store.saveMoodSchedule(schedule);
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    }
  }

  private async saveFeedingMethod(method: FeedingMethod): Promise<void> {
    try {
      await store.saveFeedingMethod(method);
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Show the device id — the public half of the key. Short by default; the full
   * value is there for comparing two devices, which is the only way to tell one
   * apart from another when there is no account to look at.
   */
  private renderDevice(): void {
    const id = store.deviceId ?? "";
    const slot = this.querySelector<HTMLElement>('[data-role="device-id"]');
    if (slot) {
      slot.textContent = !id
        ? t("common.unavailable")
        : this.idRevealed
          ? id
          : `${id.slice(0, 12)}…${id.slice(-4)}`;
      slot.title = id;
    }
    const button = this.querySelector<HTMLButtonElement>('[data-action="reveal-id"]');
    if (button) button.textContent = this.idRevealed ? t("settings.hide") : t("settings.show");
  }

  private async copyId(event: MouseEvent): Promise<void> {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-action='copy-id']",
    );
    if (!button || !store.deviceId) return;
    button.textContent = (await copyText(store.deviceId))
      ? t("common.copied")
      : t("common.copyFailed");
  }

  private async loadCaregivers(): Promise<void> {
    try {
      this.caregivers = await store.repo.caregivers();
    } catch {
      this.caregivers = [];
    }
    this.renderCaregivers();
    await this.refreshJoins();
  }

  /** Re-read only the waiting join requests (cheaper than the whole screen). */
  private async refreshJoins(): Promise<void> {
    try {
      this.joins = await store.repo.joinRequests();
    } catch {
      // Sync may be off, or there may be no child yet; either way there is
      // nothing waiting to be shown.
      this.joins = [];
    }
    this.renderJoins();
  }

  private async refreshSync(): Promise<void> {
    try {
      this.syncInfo = await store.repo.syncStatus();
    } catch {
      this.syncInfo = null;
    }
    this.renderSync();
  }

  private async refreshRendezvous(): Promise<void> {
    try {
      const next = await store.repo.rendezvousSettings();
      if (sameRendezvous(this.rendezvous, next)) return;
      this.rendezvous = next;
    } catch {
      this.rendezvous = null;
    }
    this.renderRendezvous();
  }

  private renderRendezvous(): void {
    const info = this.rendezvous;
    const card = this.querySelector<HTMLElement>('[data-slot="rendezvous-card"]');
    // The card exists on every platform; only Android has the schedule.
    if (card) card.style.display = info?.supported ? "" : "none";
    if (!info?.supported) return;

    this.querySelector<LlChipGroup>('[data-role="rendezvous"]')?.configure({
      options: [
        { id: "off", label: "common.off" },
        { id: "on", label: "common.on" },
      ],
      value: info.enabled ? "on" : "off",
      toggle: false,
    });

    // Keep an interval saved by an older build selectable even when it is not
    // one of the presets, so changing the toggle cannot silently overwrite it.
    const presets = [15, 30, 60];
    const values = presets.includes(info.intervalMinutes)
      ? presets
      : [...presets, info.intervalMinutes].sort((a, b) => a - b);
    this.querySelector<LlChipGroup>('[data-role="rendezvous-interval"]')?.configure({
      options: values.map((minutes) => ({
        id: String(minutes),
        label: t("settings.rendezvousMinutes", { count: minutes }),
      })),
      value: String(info.intervalMinutes),
      toggle: false,
      translate: false,
    });

    const intervalSlot = this.querySelector<HTMLElement>('[data-slot="rendezvous-interval"]');
    if (intervalSlot) intervalSlot.hidden = !info.enabled;

    const status = this.querySelector<HTMLElement>('[data-slot="rendezvous-status"]');
    if (status) {
      if (!info.enabled) {
        status.textContent = t("settings.rendezvousOff");
      } else {
        const next = info.nextAt
          ? moment(info.nextAt).format("LT")
          : t("settings.rendezvousUnknown");
        status.textContent = t("settings.rendezvousNext", {
          minutes: info.intervalMinutes,
          time: next,
        });
      }
    }

    // The permission only matters once the user has turned the schedule on.
    const denied = info.enabled && !info.exactAlarmAllowed;
    const warning = this.querySelector<HTMLElement>('[data-slot="rendezvous-warning"]');
    if (warning) {
      warning.hidden = !denied;
      warning.textContent = denied ? t("settings.rendezvousInexact") : "";
    }
    const button = this.querySelector<HTMLButtonElement>('[data-action="exact-alarm"]');
    if (button) button.hidden = !denied;
  }

  private async saveRendezvous(enabled: boolean, intervalMinutes: number): Promise<void> {
    try {
      this.rendezvous = await store.repo.saveRendezvousSettings(enabled, intervalMinutes);
      this.renderRendezvous();
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    }
  }

  private async openExactAlarms(): Promise<void> {
    try {
      await store.repo.openExactAlarmSettings();
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    }
  }

  private async forceSync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    this.renderSync();
    try {
      this.syncInfo = await store.repo.forceSync();
      const info = this.syncInfo;
      const reached = info.peers.filter((peer) => peer.state === "ok").length;
      if (info.error) {
        ui.toast("error", info.error);
      } else if (reached > 0) {
        ui.toast(
          "success",
          t("settings.syncDone", {
            count: reached,
            received: info.received,
            sent: info.sent,
          }),
        );
      } else if (!info.peers.length) {
        ui.toast("error", t("settings.noPeers"));
      } else {
        ui.toast("error", t("settings.syncNoPeerReached"));
      }
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    } finally {
      this.syncing = false;
      this.renderSync();
    }
  }

  private renderSync(): void {
    const info = this.syncInfo;

    const line = this.querySelector<HTMLElement>('[data-slot="sync-status"]');
    if (line) {
      if (!info) {
        line.textContent = t("settings.syncUnavailable");
      } else if (info.running) {
        const total = info.peers.length;
        const done = info.peers.filter((peer) => peer.state !== "syncing").length;
        line.textContent = total
          ? t("settings.syncingPeers", { done, total })
          : t("settings.syncing");
      } else if (info.error) {
        line.textContent = info.error;
      } else if (info.last_synced_at) {
        const moved =
          info.received || info.sent
            ? t("settings.moved", { received: info.received, sent: info.sent })
            : "";
        line.textContent = t("settings.lastSynced", {
          ago: ago(info.last_synced_at),
          moved,
        });
      } else {
        line.textContent = t("settings.notSyncedYet");
      }
    }

    const button = this.querySelector<HTMLButtonElement>('[data-action="sync"]');
    if (button) {
      const busy = this.syncing || info?.running === true;
      button.disabled = busy;
      button.textContent = busy ? t("settings.syncing") : t("settings.syncNow");
    }

    const slot = this.querySelector<HTMLElement>('[data-slot="peers"]');
    if (!slot) return;

    const peers = info?.peers ?? [];
    if (this.removing && !peers.some((peer) => peer.addr === this.removing)) {
      this.removing = null;
    }
    if (!peers.length) {
      const empty = document.createElement("p");
      empty.className = "note";
      empty.textContent = t("settings.noPeers");
      slot.replaceChildren(empty);
      return;
    }
    slot.replaceChildren(...peers.map((peer) => this.peerRow(peer)));
  }

  private peerRow(peer: SyncPeer): HTMLElement {
    const row = document.createElement("div");
    row.className = `sync-peer is-${peer.state}`;

    const body = document.createElement("div");
    body.className = "sync-peer-body";

    const who = document.createElement("div");
    who.className = "sync-peer-who";
    who.textContent = this.peerLabel(peer);
    who.title = peer.addr;

    const meta = document.createElement("div");
    meta.className = "sync-peer-meta";
    meta.textContent = this.peerDetail(peer);

    body.append(who, meta);
    if (peer.error) {
      const error = document.createElement("div");
      error.className = "sync-peer-error";
      error.textContent = peer.error;
      body.append(error);
    }

    const actions = document.createElement("div");
    actions.className = "sync-peer-actions";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip delete-button";
    const device = this.peerLabel(peer);
    remove.dataset.removePeer = peer.addr;
    remove.textContent =
      this.removing === peer.addr
        ? t("settings.confirmRemovePeer", { device })
        : t("settings.removePeer");
    remove.setAttribute("aria-label", t("settings.removePeerNamed", { device }));
    actions.append(remove);

    row.append(body, actions);
    return row;
  }

  /** The short id Settings shows for a device, or a generic label. */
  private peerLabel(peer: SyncPeer): string {
    return peer.peer_id
      ? `${peer.peer_id.slice(0, 8)}…${peer.peer_id.slice(-4)}`
      : t("common.unknownDevice");
  }

  /**
   * Forget a device. The first tap only asks: removing the wrong peer stops a
   * working phone from syncing, and the confirmation names who is about to go.
   */
  private async removePeer(addr: string): Promise<void> {
    if (this.removing !== addr) {
      this.removing = addr;
      this.renderSync();
      return;
    }
    this.removing = null;
    try {
      this.syncInfo = await store.repo.removePeer(addr);
      ui.toast("success", t("settings.peerRemoved"));
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    } finally {
      this.renderSync();
    }
  }

  private peerDetail(peer: SyncPeer): string {
    switch (peer.state) {
      case "syncing":
        return t("settings.syncing");
      case "error":
        return t("settings.peerError");
      case "ok":
        return t("settings.peerOk", {
          ago: ago(peer.last_synced_at),
          received: peer.received,
          sent: peer.sent,
        });
      default:
        return t("settings.peerIdle");
    }
  }

  /**
   * Devices asking to be let in.
   *
   * All a request carries is a device id — no name travels with it, and none can
   * be invented — so the row shows the id until they are in and have a profile.
   */
  private renderJoins(): void {
    const slot = this.querySelector<HTMLElement>('[data-slot="joins"]');
    if (!slot) return;

    const waiting = (this.joins ?? []).filter((join) => join.state === "pending");
    if (!waiting.length) {
      slot.replaceChildren();
      slot.hidden = true;
      return;
    }

    slot.hidden = false;
    slot.replaceChildren(
      ...waiting.map((join) => {
        const row = document.createElement("div");
        row.className = "baby-join";

        const who = document.createElement("span");
        who.className = "baby-join-who";
        who.textContent = t("settings.wantsToJoin", { device: join.device.slice(0, 8) });
        row.append(who);

        const actions = document.createElement("div");
        actions.className = "baby-join-actions";
        for (const [label, accept] of [
          [t("settings.accept"), true],
          [t("settings.decline"), false],
        ] as const) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = accept ? "chip" : "chip delete-button";
          button.dataset.join = join.device;
          button.dataset.accept = String(accept);
          button.textContent = label;
          actions.append(button);
        }
        row.append(actions);
        return row;
      }),
    );
  }

  private async resolveJoin(device: string, accept: boolean): Promise<void> {
    try {
      await store.repo.resolveJoin(device, accept);
      this.caregivers = null;
      this.joins = null;
      await this.loadCaregivers();
      ui.toast(
        "success",
        accept ? t("settings.theyCanJoin") : t("settings.declined"),
      );
    } catch (error) {
      ui.toast("error", error instanceof Error ? error.message : String(error));
    }
  }

  private renderCaregivers(): void {
    const slot = this.querySelector<HTMLElement>('[data-slot="caregivers"]');
    if (!slot) return;
    if (!this.caregivers || !this.caregivers.length) {
      const empty = document.createElement("p");
      empty.className = "note";
      empty.textContent = t("settings.noCaregivers");
      slot.replaceChildren(empty);
      return;
    }
    slot.replaceChildren(
      ...this.caregivers.map((caregiver) => {
        const row = new LlCaregiverRow();
        row.setAttribute("name", caregiver.name);
        row.setAttribute("role", caregiver.role);
        return row;
      }),
    );
  }
}

/** "19:00" for an `<input type="time">` value, from minutes after midnight. */
function timeValue(minute: number): string {
  const hours = String(Math.floor(minute / 60)).padStart(2, "0");
  const minutes = String(minute % 60).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Minutes after midnight from "HH:MM", or null when the value is incomplete. */
function parseTime(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

defineComponent("ll-settings", LlSettings);
