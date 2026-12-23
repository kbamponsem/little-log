import { v7 as uuidv7 } from "uuid";
import { t } from "../i18n";

/* ------------------------------------------------------------ value types */

export type EntryKind = "feed" | "sleep" | "diaper" | "mood";
export type FeedKind = "breast_left" | "breast_right" | "bottle" | "solids";
export type DiaperType = "pee" | "poop" | "both";
export type PeeShade = "pale" | "normal" | "dark";
export type Amount = "small" | "medium" | "large";
export type PoopColor =
  | "mustard"
  | "yellow"
  | "green"
  | "brown"
  | "dark"
  | "pale"
  | "red_streaked";
export type Consistency = "liquid" | "runny" | "soft" | "pasty" | "firm" | "hard";
export type SleepLocation = "crib" | "arms" | "couch" | "stroller" | "car" | "parents_bed";
export type WakeMood = "calm" | "fussy" | "cried";
/** How the baby felt overall across a day. */
export type Mood = "happy" | "content" | "fussy" | "unwell" | "hard_day";
export type Role = "owner" | "co_parent" | "caregiver";
export type Theme = "auto" | "light" | "dark";
/** Which quick-feed buttons this device's home-screen widget shows. Local only. */
export type FeedingMethod = "breastfeeding" | "bottle" | "solids";

/** This device's daily mood check-in reminder. Local, never replicated. */
export interface MoodSchedule {
  enabled: boolean;
  /** Minutes after local midnight (0–1439). */
  minute: number;
}

export const DEFAULT_MOOD_SCHEDULE: MoodSchedule = { enabled: false, minute: 19 * 60 };
/** Where a device's request to join a child's log has got to. */
export type JoinState = "pending" | "accepted" | "declined";
export type AmountUnit = "ml" | "min";
export type TabName = "today" | "hist" | "trend" | "baby";

/* ---------------------------------------------------------------- records */

/** One logged event. Mirrors `little-log-core`'s `Entry`. */
export interface Entry {
  id: string;
  baby_id: string | null;
  kind: EntryKind;
  /** Start of the event (for sleep) or the time it happened, ms since epoch UTC. */
  occurred_at: number;
  /** Sleep end; `null` while a sleep is still running. */
  ended_at: number | null;
  /** When the running feed was paused; `null` while it is counting. */
  paused_at: number | null;
  /** Paused time already excluded from the feed's duration. */
  paused_ms: number;
  feed_kind: FeedKind | null;
  amount: number | null;
  amount_unit: AmountUnit | null;
  diaper_type: DiaperType | null;
  pee_shade: PeeShade | null;
  pee_amount: Amount | null;
  poop_color: PoopColor | null;
  consistency: Consistency | null;
  poop_amount: Amount | null;
  sleep_location: SleepLocation | null;
  wake_mood: WakeMood | null;
  /** How the baby felt overall, for a `mood` entry. */
  mood: Mood | null;
  note: string | null;
  /** File name of the photo on disk, e.g. "<entryId>.jpg". */
  photo: string | null;
  caregiver_id: string | null;
  created_at: number;
  updated_at: number;
  /** Soft-delete tombstone: 0 | 1. */
  deleted: 0 | 1;
}

/** What the inviter said about a join request, and something to show for it. */
export interface JoinProgress {
  state: JoinState;
  message: string;
}

/** A device waiting to be let into a child's log. */
export interface JoinRequest {
  topic: string;
  /** The asking device's id — the hex of its public key. */
  device: string;
  role: Role;
  requested_at: number;
  state: JoinState;
}

/** How the last sync attempt with one peer went. */
export type PeerSyncState = "idle" | "syncing" | "ok" | "error";

/** One device this log knows how to reach. */
export interface SyncPeer {
  /** The stored ticket; useful for diagnostics. */
  addr: string;
  /** The peer's device id, when the ticket decodes. */
  peer_id: string | null;
  state: PeerSyncState;
  last_synced_at: number | null;
  /** What this peer moved in the last completed round. */
  received: number;
  sent: number;
  error: string | null;
}

/** What the Settings sync card renders. */
export interface SyncStatus {
  running: boolean;
  last_synced_at: number | null;
  /** Totals for the last completed round. */
  received: number;
  sent: number;
  /** Events the last round could not store. */
  rejected: number;
  peers: SyncPeer[];
  error: string | null;
}

/**
 * The Android rendezvous schedule. `supported` is false on desktop, where the
 * card is hidden.
 */
export interface RendezvousSettings {
  supported: boolean;
  enabled: boolean;
  intervalMinutes: number;
  exactAlarmAllowed: boolean;
  /** The next slot, epoch millis, when one is booked. */
  nextAt?: number | null;
  minIntervalMinutes: number;
}

/** What started a sync round. */
export type SyncTrigger = "foreground" | "background" | "join" | "rendezvous";

/** One peer inside a logged round. */
export interface SyncLogPeer {
  peer_id: string | null;
  received: number;
  sent: number;
  error: string | null;
}

/** One completed sync round, as shown by Settings → View log. */
export interface SyncLogEntry {
  /** When the round finished, epoch millis. */
  at: number;
  trigger: SyncTrigger;
  received: number;
  sent: number;
  /** Events the peer offered that this device could not store. */
  rejected: number;
  /** How many identical failures this row stands for (1 normally). */
  count: number;
  peers: SyncLogPeer[];
  error: string | null;
}

export interface Baby {
  id?: string;
  name: string;
  /** Birthday as `YYYY-MM-DD`, or "". */
  born: string;
  /** File name of the profile picture in `photos/`, when set. */
  photo?: string | null;
}

export interface Caregiver {
  id?: string;
  name: string;
  email?: string;
  role: Role;
}

export type NewEntry = Pick<Entry, "kind" | "occurred_at"> & Partial<Entry>;

/* ------------------------------------------------------------ option lists */

/**
 * One choice in a chip group.
 *
 * `label` is an i18n key (see `src/i18n/locales`), not display text: the lists
 * below are built once at module load, while the language can change at any
 * time. Render it through `labelOf()` or i18next's `t()`.
 */
export interface Labeled<T extends string> {
  id: T;
  label: string;
}

export interface ChoiceOption<T extends string = string> extends Labeled<T> {
  /** Icon name (see icons.ts). */
  icon?: string;
  /** Several icons rendered together (the diaper "Both" card). */
  icons?: string[];
  /** Colour dot (poop colours). */
  dot?: string;
}

export const FEED_KINDS: ChoiceOption<FeedKind>[] = [
  { id: "breast_left", label: "option.feed.breast_left", icon: "breast_left" },
  { id: "breast_right", label: "option.feed.breast_right", icon: "breast_right" },
  { id: "bottle", label: "option.feed.bottle", icon: "milk" },
  { id: "solids", label: "option.feed.solids", icon: "utensils" },
];

export const DIAPER_TYPES: ChoiceOption<DiaperType>[] = [
  { id: "pee", label: "option.diaper.pee", icon: "droplet" },
  { id: "poop", label: "option.diaper.poop", icon: "poop" },
  { id: "both", label: "option.diaper.both", icons: ["droplet", "poop"] },
];

export const PEE_SHADES: Labeled<PeeShade>[] = [
  { id: "pale", label: "option.peeShade.pale" },
  { id: "normal", label: "option.peeShade.normal" },
  { id: "dark", label: "option.peeShade.dark" },
];

export const AMOUNTS: Labeled<Amount>[] = [
  { id: "small", label: "option.amount.small" },
  { id: "medium", label: "option.amount.medium" },
  { id: "large", label: "option.amount.large" },
];

export const POOP_COLORS: ChoiceOption<PoopColor>[] = [
  { id: "mustard", label: "option.poopColor.mustard", dot: "#d4a82a" },
  { id: "yellow", label: "option.poopColor.yellow", dot: "#e6cf4a" },
  { id: "green", label: "option.poopColor.green", dot: "#5a7a2a" },
  { id: "brown", label: "option.poopColor.brown", dot: "#6b4423" },
  { id: "dark", label: "option.poopColor.dark", dot: "#2a1a10" },
  { id: "pale", label: "option.poopColor.pale", dot: "#d9d2b8" },
  { id: "red_streaked", label: "option.poopColor.red_streaked", dot: "#a8322d" },
];

export const CONSISTENCIES: Labeled<Consistency>[] = [
  { id: "liquid", label: "option.consistency.liquid" },
  { id: "runny", label: "option.consistency.runny" },
  { id: "soft", label: "option.consistency.soft" },
  { id: "pasty", label: "option.consistency.pasty" },
  { id: "firm", label: "option.consistency.firm" },
  { id: "hard", label: "option.consistency.hard" },
];

export const SLEEP_LOCATIONS: Labeled<SleepLocation>[] = [
  { id: "crib", label: "option.sleepLocation.crib" },
  { id: "arms", label: "option.sleepLocation.arms" },
  { id: "couch", label: "option.sleepLocation.couch" },
  { id: "stroller", label: "option.sleepLocation.stroller" },
  { id: "car", label: "option.sleepLocation.car" },
  { id: "parents_bed", label: "option.sleepLocation.parents_bed" },
];

export const WAKE_MOODS: Labeled<WakeMood>[] = [
  { id: "calm", label: "option.wakeMood.calm" },
  { id: "fussy", label: "option.wakeMood.fussy" },
  { id: "cried", label: "option.wakeMood.cried" },
];

export const MOODS: ChoiceOption<Mood>[] = [
  { id: "happy", label: "option.mood.happy", icon: "laugh" },
  { id: "content", label: "option.mood.content", icon: "smile" },
  { id: "fussy", label: "option.mood.fussy", icon: "annoyed" },
  { id: "unwell", label: "option.mood.unwell", icon: "thermometer" },
  { id: "hard_day", label: "option.mood.hard_day", icon: "frown" },
];

export const THEMES: Labeled<Theme>[] = [
  { id: "auto", label: "option.theme.auto" },
  { id: "light", label: "option.theme.light" },
  { id: "dark", label: "option.theme.dark" },
];

export const FEEDING_METHODS: Labeled<FeedingMethod>[] = [
  { id: "breastfeeding", label: "option.feedingMethod.breastfeeding" },
  { id: "bottle", label: "option.feedingMethod.bottle" },
  { id: "solids", label: "option.feedingMethod.solids" },
];

export const INVITE_ROLES: Labeled<Extract<Role, "co_parent" | "caregiver">>[] = [
  { id: "co_parent", label: "option.inviteRole.co_parent" },
  { id: "caregiver", label: "option.inviteRole.caregiver" },
];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "option.role.owner",
  co_parent: "option.role.co_parent",
  caregiver: "option.role.caregiver",
};

export const TABS: Array<{ id: TabName; icon: string; label: string }> = [
  { id: "today", icon: "house", label: "option.tab.today" },
  { id: "hist", icon: "book-open", label: "option.tab.hist" },
  { id: "trend", icon: "chart-column", label: "option.tab.trend" },
  { id: "baby", icon: "baby", label: "option.tab.baby" },
];

/** Poop colours worth mentioning to a pediatrician. */
export const ALERT_POOP_COLORS: PoopColor[] = ["red_streaked", "dark", "pale"];

/* ---------------------------------------------------------------- helpers */

export function labelOf<T extends string>(
  options: readonly Labeled<T>[],
  id: T | null | undefined,
): string {
  const label = options.find((option) => option.id === id)?.label;
  return label ? t(label) : (id ?? "");
}

/** Build a fully-populated entry with device-generated UUIDv7 id (idempotent writes). */
export function newEntry(fields: NewEntry): Entry {
  const now = Date.now();
  return {
    id: uuidv7(),
    baby_id: null,
    ended_at: null,
    paused_at: null,
    paused_ms: 0,
    feed_kind: null,
    amount: null,
    amount_unit: null,
    diaper_type: null,
    pee_shade: null,
    pee_amount: null,
    poop_color: null,
    consistency: null,
    poop_amount: null,
    sleep_location: null,
    wake_mood: null,
    mood: null,
    note: null,
    photo: null,
    caregiver_id: null,
    created_at: now,
    updated_at: now,
    deleted: 0,
    ...fields,
  };
}
