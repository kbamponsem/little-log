import { defineComponent, LLComponent } from "../../core/component";
import type { SheetElement } from "../../core/component";
import { $, focusInside } from "../../core/dom";
import { ui, type SheetRequest } from "../../core/ui-store";
import "./ll-sheet-host.css";

const SHEET_TAGS: Record<SheetRequest["name"], string> = {
  feed: "ll-feed-sheet",
  diaper: "ll-diaper-sheet",
  sleep: "ll-sleep-sheet",
  mood: "ll-mood-sheet",
  detail: "ll-detail-sheet",
  babies: "ll-babies-sheet",
  "add-baby": "ll-add-baby-sheet",
  invite: "ll-invite-sheet",
  join: "ll-join-sheet",
  theme: "ll-theme-sheet",
  "sync-log": "ll-sync-log-sheet",
};

/** Sheets that take configuration from the request before they open. */
interface ConfigurableSheet extends SheetElement {
  entryId?: string | null;
}

/**
 * The bottom-sheet host. It owns the scrim, the sliding `.sheet` container,
 * focus handling and Escape/scrim dismissal.
 *
 * It follows `ui.sheet`: when a request appears it mounts the matching sheet
 * component, when the request clears it unmounts it. Sheets close themselves
 * with `ui.closeSheet()` (see core/sheet.ts).
 */
export class LlSheetHost extends LLComponent {
  /** How long a closing sheet takes to slide away; mirrors `--dur-exit`. */
  private static readonly CLOSE_MS = 200;

  private mounted: SheetElement | null = null;
  private rendered: SheetRequest | null = null;
  private opener: HTMLElement | null = null;
  /** A sheet that has been closed but is still animating out. */
  private leaving: { node: HTMLElement; timer: number } | null = null;

  protected template(): string {
    return `<div class="scrim" data-scrim></div><section class="sheet" data-sheet><div class="sheet-panel" data-panel></div></section>`;
  }

  protected mount(): void {
    $("[data-scrim]", this)?.addEventListener("click", () => {
      if (this.mounted?.dismissible !== false) ui.closeSheet();
    });
  }

  protected subscribe(): void {
    this.watch(ui, () => this.sync());
    document.addEventListener("keydown", this.onKeydown);
    this.sync();
  }

  protected disconnect(): void {
    document.removeEventListener("keydown", this.onKeydown);
    this.dropLeaving();
  }

  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !this.mounted) return;
    if (this.mounted.dismissible !== false) ui.closeSheet();
  };

  /** Mount or unmount whatever `ui.sheet` asks for. */
  private sync(): void {
    const request = ui.sheet;
    if (request === this.rendered) return; // only react to real open/close
    this.rendered = request;
    this.teardown();
    if (request) this.open(request);
  }

  private open(request: SheetRequest): void {
    const container = $<HTMLElement>("[data-sheet]", this);
    const panel = $<HTMLElement>("[data-panel]", this);
    if (!container || !panel) return;

    // A sheet still sliding out would sit behind the new one.
    this.dropLeaving();

    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const sheet = document.createElement(SHEET_TAGS[request.name]) as ConfigurableSheet;
    sheet.dataset.sheetName = request.name;
    if (request.entryId !== undefined) sheet.entryId = request.entryId;

    panel.append(sheet);
    this.mounted = sheet;
    container.classList.add("open");
    $("[data-scrim]", this)?.classList.add("open");

    const selector = sheet.autofocusSelector ?? "#close";
    if (!focusInside(sheet, selector)) focusInside(sheet, "input,textarea,#close");
  }

  private teardown(): void {
    const sheet = this.mounted;
    const container = $<HTMLElement>("[data-sheet]", this);
    const scrim = $("[data-scrim]", this);
    this.mounted = null;
    const wasOpen = container?.classList.contains("open") ?? false;
    container?.classList.remove("open");
    scrim?.classList.remove("open");
    if (!sheet) return;

    // Removing the node straight away makes the sheet vanish instead of
    // sliding away. It stays in the tree until the transition ends, unless
    // the device asked for less motion.
    if (wasOpen && !this.prefersReducedMotion()) {
      this.leaving = {
        node: sheet,
        timer: window.setTimeout(() => this.dropLeaving(), LlSheetHost.CLOSE_MS),
      };
    } else {
      sheet.remove();
    }

    sheet.onSheetClosed?.();
    if (this.opener?.isConnected) this.opener.focus({ preventScroll: true });
    this.opener = null;
  }

  /** Remove the sheet that was closing, if there still is one. */
  private dropLeaving(): void {
    if (!this.leaving) return;
    window.clearTimeout(this.leaving.timer);
    this.leaving.node.remove();
    this.leaving = null;
  }

  private prefersReducedMotion(): boolean {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
}

defineComponent("ll-sheet-host", LlSheetHost);
