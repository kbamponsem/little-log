//! Tauri commands — the app's side of the storage-adapter contract that
//! `web/src/data/storage.ts` (TauriAdapter) calls.
//!
//! Everything runs against the on-device SQLite file, so the app is fully
//! usable offline. Commands never panic: they return a `String` error the UI
//! can show.

use base64::Engine;
use little_log_core::model::{
    Baby, Caregiver, Entry, FeedingMethod, JoinState, MoodSchedule, Role, Theme,
};
use little_log_core::repo::JoinRequest;
use little_log_core::timer::{active_timers, TimerKind};
use little_log_core::{csv, invite, photo, validate, CoreError, Repo};
use little_log_sync::forget_peer;
use serde::Serialize;
use tauri::State;

use crate::sync::{SyncLogEntry, SyncStatus};
use crate::timer_notification;
use crate::widget;
use crate::AppState;

/// Commands report failures as plain strings (Tauri needs a serialisable error).
type CmdResult<T> = Result<T, String>;

fn fail(error: CoreError) -> String {
    error.to_string()
}

/// Keep the Android timer notification in step with one saved entry.
///
/// The entry is the source of truth: this only mirrors it. `was_open` lets a
/// new timer become `startTimer` and a later write become `updateTimer`, so the
/// Kotlin side never has to guess which one it is.
fn notify_timer(app: &tauri::AppHandle, repo: &Repo, stored: &Entry, previous: Option<&Entry>) {
    let Some(kind) = TimerKind::of_entry(stored.kind) else {
        return;
    };
    let previous_kind = previous.and_then(|old| TimerKind::of_entry(old.kind));
    let was_open = previous.is_some_and(|old| {
        old.ended_at.is_none() && !old.deleted && TimerKind::of_entry(old.kind).is_some()
    });

    // Moving a running entry to another child (or changing its kind) leaves the
    // old notification behind otherwise; one notification per baby and kind.
    if let Some(old) = previous.filter(|old| {
        old.ended_at.is_none()
            && !old.deleted
            && (old.baby_id != stored.baby_id || previous_kind != Some(kind))
    }) {
        if let Some(old_kind) = previous_kind {
            if let Err(error) =
                timer_notification::stop(app, old_kind, old.baby_id.as_deref(), Some(&old.id))
            {
                eprintln!("timer notification: {error}");
            }
        }
    }

    let open = stored.ended_at.is_none() && !stored.deleted;
    let result = match (was_open, open) {
        // A newly started timer.
        (false, true) => active_timers(repo)
            .ok()
            .and_then(|timers| timers.into_iter().find(|timer| timer.entry_id == stored.id))
            .map_or(Ok(()), |timer| timer_notification::start(app, &timer)),
        // An edit to the timer that is already showing.
        (true, true) => active_timers(repo)
            .ok()
            .and_then(|timers| timers.into_iter().find(|timer| timer.entry_id == stored.id))
            .map_or(Ok(()), |timer| timer_notification::update(app, &timer)),
        // It was running and is now stopped, deleted or replaced.
        (true, false) => {
            timer_notification::stop(app, kind, stored.baby_id.as_deref(), Some(&stored.id))
        }
        // Logging a feed that was already finished does not touch a different
        // running timer for the same child.
        (false, false) => Ok(()),
    };
    if let Err(error) = result {
        // Never let a notification failure turn a saved feed into an error.
        eprintln!("timer notification: {error}");
    }
}

/// What `device_identity` hands the frontend: this device's id.
///
/// There is no login. The id is the hex of the device's ed25519 public key,
/// generated the first time the app opens — see `little_log_core::keystore`.
#[derive(Serialize)]
pub struct Identity {
    pub id: String,
}

#[derive(Serialize)]
pub struct SyncReport {
    pub pushed: usize,
    pub pulled: usize,
    pub cursor: Option<String>,
    pub message: String,
}

/* --------------------------------------------------------------- identity */

/// This device's identity — no login, no account, no password.
///
/// Generated on first open and kept on the device; every event it authors is
/// signed with the matching key.
#[tauri::command]
pub fn device_identity(state: State<'_, AppState>) -> CmdResult<Identity> {
    let id = state.repo().device_key().map_err(fail)?.id();
    Ok(Identity { id })
}

/// This device's appearance preference. Never replicated.
#[tauri::command]
pub fn device_theme(state: State<'_, AppState>) -> CmdResult<Theme> {
    state.repo().device_theme().map_err(fail)
}

#[tauri::command]
pub fn save_device_theme(state: State<'_, AppState>, theme: Theme) -> CmdResult<()> {
    state.repo().save_device_theme(theme).map_err(fail)
}

/// Which quick-feed buttons this device's home-screen widget shows.
#[tauri::command]
pub fn device_feeding_method(state: State<'_, AppState>) -> CmdResult<FeedingMethod> {
    state.repo().feeding_method().map_err(fail)
}

#[tauri::command]
pub fn save_device_feeding_method(
    state: State<'_, AppState>,
    method: FeedingMethod,
) -> CmdResult<()> {
    state
        .repo()
        .save_device_feeding_method(method)
        .map_err(fail)?;
    let _ = widget::refresh(state.widget_paths(), widget::tz_offset_minutes());
    Ok(())
}

/// This device's daily mood check-in reminder. Local; never replicated.
#[tauri::command]
pub fn device_mood_schedule(state: State<'_, AppState>) -> CmdResult<MoodSchedule> {
    state.repo().mood_schedule().map_err(fail)
}

#[tauri::command]
pub fn save_device_mood_schedule(
    state: State<'_, AppState>,
    schedule: MoodSchedule,
) -> CmdResult<()> {
    state
        .repo()
        .save_device_mood_schedule(&schedule)
        .map_err(fail)
}

/* ---------------------------------------------------------------- entries */

/// Every live entry for the child this device is looking at, newest first.
///
/// Scoped, not global: the screens show one child, so handing them every
/// child's rows would make "today" count a sibling's feeds.
#[tauri::command]
pub fn list_entries(state: State<'_, AppState>) -> CmdResult<Vec<Entry>> {
    let repo = state.repo();
    let Some(baby_id) = repo.current_baby().map_err(fail)?.and_then(|baby| baby.id) else {
        return Ok(Vec::new());
    };
    repo.entries_for(&baby_id).map_err(fail)
}

/// Log one entry: author an event, fold the row, then catch up with peers.
///
/// The row is a *result* of the event now, never written directly — with one
/// deliberate exception: a running feed or sleep is a local draft until it
/// stops. Authoring the start would let a peer receive a session with no end,
/// so the finished session becomes the first event.
#[tauri::command]
pub fn save_entry(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    entry: Entry,
) -> CmdResult<Entry> {
    let mut entry = entry;

    // Carry the photo in the event: a peer has no access to this device's
    // photos/ directory, so the event is what makes the image travel with it.
    // Read it before taking the repo lock; it is file I/O, not database work.
    let photo = if entry.photo.is_some() {
        photo::read_photo(&state.photos_dir(), &entry.id).ok()
    } else {
        None
    };

    let repo = state.repo();

    if entry.baby_id.is_none() {
        entry.baby_id = repo.current_baby().map_err(fail)?.and_then(|baby| baby.id);
    }

    let previous = repo.entry(&entry.id).map_err(fail)?;

    // A running feed or sleep is a local draft, not an event yet. If it were
    // authored now, a peer could receive the start without the stop and show an
    // orphaned timer forever. The finish below authors the one finished event.
    let live_draft = (entry.is_feeding() || entry.is_sleeping())
        && repo.log().for_entry(&entry.id).map_err(fail)?.is_empty();
    if live_draft {
        let stored = repo.save_local_entry(&entry).map_err(fail)?;
        notify_timer(&app, &repo, &stored, previous.as_ref());
        return Ok(stored);
    }

    let key = repo.device_key().map_err(fail)?;
    // Seeded from the log's newest head, so a restart cannot author a write that
    // sorts before something already stored.
    let mut clock = repo.clock(key.id()).map_err(fail)?;
    let stored = repo
        .record_new_entry_with_photo(&key, &mut clock, &entry, photo.as_deref())
        .map_err(fail)?;
    notify_timer(&app, &repo, &stored, previous.as_ref());
    drop(repo);

    // A round is a catch-up, not something the parent waits on.
    state.sync_in_background();
    Ok(stored)
}

/// Tombstone one entry, as an event, so other devices converge on the delete.
#[tauri::command]
pub fn delete_entry(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    entry_id: String,
) -> CmdResult<Entry> {
    let repo = state.repo();
    let old = repo
        .entry(&entry_id)
        .map_err(fail)?
        .ok_or_else(|| CoreError::NotFound(entry_id.clone()).to_string())?;

    // A live draft never reached the log, so there is nothing for peers to
    // tombstone. Delete the local row and do not publish a delete event.
    if repo.log().for_entry(&entry_id).map_err(fail)?.is_empty() {
        if old.ended_at.is_none() && !old.deleted {
            if let Some(kind) = TimerKind::of_entry(old.kind) {
                if let Err(error) =
                    timer_notification::stop(&app, kind, old.baby_id.as_deref(), Some(&old.id))
                {
                    eprintln!("timer notification: {error}");
                }
            }
        }
        repo.discard_local_entry(&entry_id).map_err(fail)?;
        drop(repo);
        let mut deleted = old;
        deleted.deleted = true;
        return Ok(deleted);
    }

    let key = repo.device_key().map_err(fail)?;
    let mut clock = repo.clock(key.id()).map_err(fail)?;
    repo.record_delete(&key, &mut clock, &entry_id)
        .map_err(fail)?;
    let stored = repo
        .entry(&entry_id)
        .map_err(fail)?
        .ok_or_else(|| CoreError::NotFound(entry_id.clone()).to_string())?;
    if old.ended_at.is_none() && !old.deleted {
        if let Some(kind) = TimerKind::of_entry(old.kind) {
            if let Err(error) =
                timer_notification::stop(&app, kind, old.baby_id.as_deref(), Some(&old.id))
            {
                eprintln!("timer notification: {error}");
            }
        }
    }
    drop(repo);

    state.sync_in_background();
    Ok(stored)
}

/* ----------------------------------------------------------------- babies */

/// Every child in this log, oldest first.
#[tauri::command]
pub fn list_babies(state: State<'_, AppState>) -> CmdResult<Vec<Baby>> {
    state.repo().babies().map_err(fail)
}

/// The child this device is looking at, or `None` when the log holds none yet
/// — which is exactly when the app should ask for one.
#[tauri::command]
pub fn current_baby(state: State<'_, AppState>) -> CmdResult<Option<Baby>> {
    state.repo().current_baby().map_err(fail)
}

/// Add a child: a fresh id, a fresh group key and a first profile event, so
/// everything logged about it is sealed and can be handed to another device.
///
/// The new child also becomes the one this device is looking at, because you
/// have just been looking at its name.
#[tauri::command]
pub fn create_baby(state: State<'_, AppState>, name: String, born: String) -> CmdResult<Baby> {
    let repo = state.repo();
    let key = repo.device_key().map_err(fail)?;
    let mut clock = repo.clock(key.id()).map_err(fail)?;

    let baby = repo
        .create_baby(&key, &mut clock, &name, &born)
        .map_err(fail)?;
    if let Some(id) = baby.id.as_deref() {
        repo.set_current_baby(id).map_err(fail)?;
    }
    Ok(baby)
}

/// Save a child's name, birthday and picture as a profile write, so the change
/// reaches the other devices rather than only this one's row.
#[tauri::command]
pub fn save_baby(state: State<'_, AppState>, app: tauri::AppHandle, baby: Baby) -> CmdResult<Baby> {
    // Carry the picture in the event, like an entry's photo: a peer has no
    // access to this device's photos/ directory. Read it before the repo lock.
    let photo = match (baby.id.as_deref(), baby.photo.as_deref()) {
        (Some(id), Some(_)) => {
            photo::read_photo(&state.photos_dir(), &photo::baby_photo_id(id)).ok()
        }
        _ => None,
    };

    let repo = state.repo();
    let key = repo.device_key().map_err(fail)?;
    let mut clock = repo.clock(key.id()).map_err(fail)?;
    let stored = repo
        .save_profile_with_photo(&key, &mut clock, &baby, photo.as_deref())
        .map_err(fail)?;
    drop(repo);
    // A renamed child changes the timer title; a picture does not, but syncing
    // the whole set is cheap and keeps the two paths from drifting.
    state.sync_timer_notifications(&app);
    Ok(stored)
}

/// Point this device at a child. Local only: it changes nobody else's view.
#[tauri::command]
pub fn set_current_baby(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    baby_id: String,
) -> CmdResult<()> {
    state.repo().set_current_baby(&baby_id).map_err(fail)?;
    // A legacy entry with no child takes its name from the current child.
    state.sync_timer_notifications(&app);
    Ok(())
}

#[tauri::command]
pub fn list_caregivers(state: State<'_, AppState>) -> CmdResult<Vec<Caregiver>> {
    state.repo().caregivers().map_err(fail)
}

/// A ready-to-send invite link for the child this device is looking at.
///
/// The link carries the topic, the group key, the role and *this device's
/// address* (see `little_log_core::invite`), so it is a secret: whoever holds it
/// can read and add to that child's log. It needs no server — the other device
/// redeems it and dials us directly.
#[tauri::command]
pub fn create_invite(state: State<'_, AppState>, role: Role) -> CmdResult<String> {
    eprintln!(
        "cmd: create_invite start (thread={:?})",
        std::thread::current().name()
    );
    let Some(sync) = state.sync() else {
        return Err(
            "Peer sync is not running on this device, so there is no address to invite to."
                .to_string(),
        );
    };
    let result = invite::Invite::mint(&state.repo(), role, sync.ticket())
        .map(|invite| invite.encode())
        .map_err(fail);
    eprintln!("cmd: create_invite done");
    result
}

/// Where a join request stands, and something to show the person waiting.
#[derive(Serialize)]
pub struct JoinProgress {
    pub state: JoinState,
    pub message: String,
}

/// Ask to join the child an invite link is for.
///
/// Returns at once: whether this device is let in is someone else's decision, so
/// the UI polls [`poll_join`]. The link carries no key, so all this buys is a
/// place in the queue — which is the point of the accept phase.
#[tauri::command]
pub fn request_join(state: State<'_, AppState>, link: String) -> CmdResult<()> {
    let invite = invite::Invite::decode(&link).map_err(fail)?;
    invite.remember(&state.repo()).map_err(fail)?;
    Ok(())
}

/// Where the join request stands, asked of the inviter.
///
/// Polling is the whole mechanism: the host answers "pending" until a person
/// there accepts, and the `accepted` answer is the only thing that carries the
/// key. On that answer this takes the key and pulls the history.
#[tauri::command]
pub fn poll_join(state: State<'_, AppState>, link: String) -> CmdResult<JoinProgress> {
    eprintln!(
        "cmd: poll_join start (thread={:?})",
        std::thread::current().name()
    );
    let invite = invite::Invite::decode(&link).map_err(fail)?;
    let Some(sync) = state.sync() else {
        return Err("Peer sync is not running on this device, so it cannot ask.".to_string());
    };
    let device = state.repo().device_key().map_err(fail)?.id();

    let reply = sync.ask_to_join(&invite, &device).map_err(fail)?;
    let progress = match reply.state {
        JoinState::Pending => JoinProgress {
            state: JoinState::Pending,
            message: "Waiting to be accepted…".to_string(),
        },
        JoinState::Declined => JoinProgress {
            state: JoinState::Declined,
            message: format!("{} declined this device.", invite.by),
        },
        JoinState::Accepted => {
            let key = reply
                .key
                .ok_or_else(|| "accepted, but no key came back".to_string())?;
            invite.accept_key(&state.repo(), &key).map_err(fail)?;

            // Now that the child is readable, pull the history — "joined" should
            // mean "and I can see them".
            let mut reached = true;
            if let Err(error) = sync.sync_with(&invite.addr) {
                reached = false;
                eprintln!("join: accepted but the first round failed: {error}");
            }
            let repo = state.repo();
            let name = repo
                .baby()
                .map_err(fail)?
                .map(|baby| baby.name)
                .unwrap_or_else(|| "the invited child".to_string());
            let entries = repo.entries().map_err(fail)?.len();
            JoinProgress {
                state: JoinState::Accepted,
                message: if reached {
                    format!("Joined {name} — {entries} entries so far.")
                } else {
                    format!("Joined {name}. The history will arrive when they are reachable.")
                },
            }
        }
    };
    eprintln!("cmd: poll_join done");
    Ok(progress)
}

/// Devices waiting to be let into the child this device is looking at.
#[tauri::command]
pub fn join_requests(state: State<'_, AppState>) -> CmdResult<Vec<JoinRequest>> {
    let repo = state.repo();
    let topic = repo
        .current_baby()
        .map_err(fail)?
        .and_then(|baby| baby.id)
        .ok_or_else(|| "there is no child to let anyone into".to_string())?;
    repo.join_requests(&topic).map_err(fail)
}

/// Accept or decline one of them.
///
/// Only an owner or co-parent may: admitting someone hands over the key that
/// opens the whole log, which is the same thing as inviting them.
#[tauri::command]
pub fn resolve_join(state: State<'_, AppState>, device: String, accept: bool) -> CmdResult<()> {
    let repo = state.repo();
    let role = repo
        .caregivers()
        .map_err(fail)?
        .first()
        .map(|caregiver| caregiver.role);
    if !matches!(role, Some(Role::Owner) | Some(Role::CoParent)) {
        return Err("Only an owner or co-parent can let someone in.".to_string());
    }
    let topic = repo
        .current_baby()
        .map_err(fail)?
        .and_then(|baby| baby.id)
        .ok_or_else(|| "there is no child to let anyone into".to_string())?;

    let state_wanted = if accept {
        JoinState::Accepted
    } else {
        JoinState::Declined
    };
    repo.resolve_join_request(&topic, &device, state_wanted)
        .map_err(fail)
}

/// The action a widget tap asked the app to open, if one is waiting.
///
/// Read once: the sheet opens on the tap that asked for it, not on every
/// resume. Nothing is logged here — saving that sheet writes the entry.
#[tauri::command]
pub fn take_widget_action(state: State<'_, AppState>) -> CmdResult<Option<String>> {
    widget::take_pending_action(state.widget_paths()).map_err(fail)
}

/* ------------------------------------------------------------------- data */

/// `time,type,what,details,notes` — the same export as the prototype.
#[tauri::command]
pub fn export_csv(state: State<'_, AppState>) -> CmdResult<String> {
    let entries = state.repo().entries().map_err(fail)?;
    Ok(csv::export(&entries, validate::now_millis()))
}

/// Soft-delete everything (tombstones), so other devices empty out too.
#[tauri::command]
pub fn delete_all(state: State<'_, AppState>, app: tauri::AppHandle) -> CmdResult<usize> {
    let author = state
        .repo()
        .caregivers()
        .map_err(fail)?
        .first()
        .and_then(|caregiver| caregiver.id.clone());
    let deleted = state.repo().delete_all(author.as_deref()).map_err(fail)?;
    // "Delete everything" also ends every running timer.
    state.sync_timer_notifications(&app);
    Ok(deleted)
}

/* ----------------------------------------------------------------- photos */

/// Store a picked photo: downscaled to ≤1280 px JPEG in `little-log-core`.
/// Returns the file name to record on the entry.
#[tauri::command]
pub fn save_photo(
    state: State<'_, AppState>,
    entry_id: String,
    bytes: Vec<u8>,
) -> CmdResult<String> {
    photo::write_photo(&state.photos_dir(), &entry_id, &bytes).map_err(fail)
}

/// Photo bytes as a data URL, for `<img>` in the WebView.
///
/// Prefer the local file. A device that received the entry over sync has no
/// file, so fall back to the copy carried inside the entry's event.
#[tauri::command]
pub fn photo_data_url(state: State<'_, AppState>, entry_id: String) -> CmdResult<String> {
    let bytes = match photo::read_photo(&state.photos_dir(), &entry_id) {
        Ok(bytes) => bytes,
        Err(_) => state
            .repo()
            .photo_bytes(&entry_id)
            .map_err(fail)?
            .ok_or_else(|| "photo not found on this device".to_string())?,
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:image/jpeg;base64,{encoded}"))
}

/// Store a child's profile picture: downscaled to ≤1280 px JPEG.
/// Returns the file name to record on the profile.
#[tauri::command]
pub fn save_baby_photo(
    state: State<'_, AppState>,
    baby_id: String,
    bytes: Vec<u8>,
) -> CmdResult<String> {
    photo::write_photo(&state.photos_dir(), &photo::baby_photo_id(&baby_id), &bytes).map_err(fail)
}

/// The profile picture as a data URL, for the avatar in the WebView.
///
/// Prefer the local file. A device that received the profile over sync has no
/// file, so fall back to the copy carried inside the profile event.
#[tauri::command]
pub fn baby_photo_data_url(state: State<'_, AppState>, baby_id: String) -> CmdResult<String> {
    let name = photo::baby_photo_id(&baby_id);
    let bytes = match photo::read_photo(&state.photos_dir(), &name) {
        Ok(bytes) => bytes,
        Err(_) => state
            .repo()
            .baby_photo_bytes(&baby_id)
            .map_err(fail)?
            .ok_or_else(|| "photo not found on this device".to_string())?,
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:image/jpeg;base64,{encoded}"))
}

/* ------------------------------------------------------------------- sync */

/// Run a round with every peer this device knows, and wait for it.
///
/// The button is an explicit user action, so it is allowed to take the time a
/// round takes (bounded by the per-peer timeout). Returning only after the
/// round means "Synced with 2 peers" is a fact, not a guess.
#[tauri::command]
pub async fn sync_now(state: State<'_, AppState>) -> CmdResult<SyncStatus> {
    let Some(sync) = state.sync().cloned() else {
        return Ok(SyncStatus::stopped(state.repo().peers().map_err(fail)?));
    };
    sync.sync_now().await;
    Ok(sync.snapshot())
}

/// The current sync state and what each known peer last did.
#[tauri::command]
pub fn sync_status(state: State<'_, AppState>) -> CmdResult<SyncStatus> {
    match state.sync() {
        Some(sync) => Ok(sync.snapshot()),
        None => Ok(SyncStatus::stopped(state.repo().peers().map_err(fail)?)),
    }
}

/// Forget one device: stop dialing every address it uses, and keep it out until
/// someone here accepts a fresh join request.
///
/// Entries and events are untouched; this only changes the address book.
#[tauri::command]
pub fn remove_peer(state: State<'_, AppState>, addr: String) -> CmdResult<SyncStatus> {
    let repo = state.repo();
    forget_peer(&repo, &addr).map_err(fail)?;
    match state.sync() {
        Some(sync) => Ok(sync.snapshot()),
        None => Ok(SyncStatus::stopped(repo.peers().map_err(fail)?)),
    }
}

/// Recent sync rounds, newest first, for Settings → View log.
#[tauri::command]
pub fn sync_log(state: State<'_, AppState>) -> CmdResult<Vec<SyncLogEntry>> {
    crate::sync::read_log(&state.widget_paths().database()).map_err(fail)
}

/// The Android rendezvous toggle and interval. Unsupported elsewhere.
#[tauri::command]
pub fn rendezvous_settings(
    app: tauri::AppHandle,
) -> CmdResult<crate::rendezvous::RendezvousSettings> {
    crate::rendezvous::settings(&app)
}

/// Save the rendezvous schedule and reschedule or cancel the alarm.
#[tauri::command]
pub fn save_rendezvous_settings(
    app: tauri::AppHandle,
    enabled: bool,
    interval_minutes: u32,
) -> CmdResult<crate::rendezvous::RendezvousSettings> {
    crate::rendezvous::save(&app, enabled, interval_minutes)
}

/// Open Android's exact-alarm settings for this app.
#[tauri::command]
pub fn open_exact_alarm_settings(app: tauri::AppHandle) -> CmdResult<()> {
    crate::rendezvous::open_exact_alarm_settings(&app)
}
