//! Little Log — the app shell.
//!
//! The frontend (`../web`, TypeScript web components) talks to these commands
//! through Tauri's IPC. Every command is a thin adapter over `little-log-core`,
//! so the app, the Android widget and the sync server share one schema, one
//! validation pass and one last-write-wins rule.

mod commands;
mod rendezvous;
mod settings;
mod timer_notification;
mod widget;

use std::path::PathBuf;

use std::sync::{Arc, Mutex, MutexGuard};

use little_log_core::model::{Caregiver, Role};
use little_log_core::timer::{active_timers, ActiveTimer};
use little_log_core::Repo;
use tauri::Manager;

pub use commands::*;
pub use settings::Settings;
pub mod sync;
pub use widget::WidgetPaths;

/// Shared state: the on-device database, the widget's files and the app-local
/// settings file.
pub struct AppState {
    repo: Mutex<Repo>,
    settings: Mutex<Settings>,
    settings_path: PathBuf,
    paths: WidgetPaths,
    /// Peer sync, or `None` when it could not start. A log with no network is
    /// still a working log, so this is not allowed to be fatal.
    sync: Option<Arc<sync::SyncService>>,
}

impl AppState {
    /// Open the database, make sure the folders exist, drain any widget taps
    /// that arrived while the app was closed, and create the local profile on
    /// first run.
    pub fn initialise(app: &tauri::AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        eprintln!("init: app_data_dir start");
        let data_dir = app.path().app_data_dir()?;
        eprintln!("init: app_data_dir done");
        let paths = WidgetPaths::new(data_dir);
        eprintln!("init: create_dir_all start");
        std::fs::create_dir_all(&paths.data_dir)?;
        eprintln!("init: create_dir_all done");
        // Tell the widget worker which directory the app actually uses.
        eprintln!("init: publish_root start");
        paths.publish_root()?;
        eprintln!("init: publish_root done");
        eprintln!("init: photos_dir start");
        std::fs::create_dir_all(paths.photos())?;
        eprintln!("init: photos_dir done");

        let settings_path = paths.data_dir.join("settings.json");
        eprintln!("init: Settings::load start");
        let settings = Settings::load(&settings_path);
        eprintln!("init: Settings::load done");

        eprintln!("init: Repo::open start");
        let t = std::time::Instant::now();
        let repo = Repo::open(paths.database())?;
        eprintln!("init: Repo::open done {:?}", t.elapsed());

        // Peer sync listens on the device key, so it starts from the same secret
        // the log signs with. A failure here (no permission, no network) must not
        // stop the app opening.
        eprintln!("init: device_key start");
        let sync = match repo.device_key() {
            Ok(key) => {
                eprintln!("init: device_key done");
                eprintln!("init: SyncService::start start");
                let t = std::time::Instant::now();
                match sync::SyncService::start(key.secret_bytes(), paths.database(), (*app).clone())
                {
                    Ok(service) => {
                        eprintln!("init: SyncService::start done {:?}", t.elapsed());
                        let service = Arc::new(service);
                        // A scheduled round that wakes while the app is open
                        // borrows this endpoint instead of binding a second one.
                        sync::register(&service);
                        Some(service)
                    }
                    Err(error) => {
                        eprintln!("sync: not started: {error}");
                        None
                    }
                }
            }
            Err(error) => {
                eprintln!("sync: no device key: {error}");
                None
            }
        };

        let state = Self {
            repo: Mutex::new(repo),
            settings: Mutex::new(settings),
            settings_path,
            paths,
            sync,
        };
        eprintln!("init: bootstrap start");
        let t = std::time::Instant::now();
        state.bootstrap()?;
        eprintln!("init: bootstrap done {:?}", t.elapsed());

        // One-tap actions queued while the app was closed (the widget can't
        // open the app, so it leaves them for us).
        eprintln!("init: drain_and_refresh start");
        let _ = widget::drain_and_refresh(&state.paths, widget::tz_offset_minutes());
        eprintln!("init: drain_and_refresh done");

        // Catch up with any peer we know about. Opening the app is exactly when a
        // parent expects yesterday's feeds from the other phone to appear.
        if let Some(sync) = &state.sync {
            eprintln!("init: sync_in_background start");
            sync.sync_in_background();
            eprintln!("init: sync_in_background done");
        }

        // A process restart (an app update, a reboot, Android reclaiming the
        // process) loses the notifications, not the timers. Re-derive them from
        // the open entries so the lock-screen clock is back before the user
        // looks. This runs off the setup thread because the plugin call talks
        // to Android and the activity may still be starting.
        let app_handle = (*app).clone();
        let timers = state.timers();
        std::thread::spawn(move || {
            if let Err(error) = timer_notification::sync(&app_handle, &timers) {
                eprintln!("timer notification: restore failed: {error}");
            }
        });

        Ok(state)
    }

    /// Lock helpers: a panicking command must not wedge the whole app.
    pub fn repo(&self) -> MutexGuard<'_, Repo> {
        self.repo
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn settings(&self) -> Settings {
        self.settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn store_settings(&self, next: Settings) {
        {
            let mut settings = self
                .settings
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *settings = next.clone();
        }
        let _ = next.save(&self.settings_path);
    }

    pub fn photos_dir(&self) -> PathBuf {
        self.paths.photos()
    }

    pub fn widget_paths(&self) -> &WidgetPaths {
        &self.paths
    }

    /// The sync service, when it started.
    pub fn sync(&self) -> Option<&Arc<sync::SyncService>> {
        self.sync.as_ref()
    }

    /// Ask for a background round with every known peer, if sync is running.
    pub fn sync_in_background(&self) {
        if let Some(sync) = &self.sync {
            sync.sync_in_background();
        }
    }

    /// The running feeds and sleeps, derived from open entries.
    pub fn timers(&self) -> Vec<ActiveTimer> {
        match active_timers(&self.repo()) {
            Ok(timers) => timers,
            Err(error) => {
                // A notification is a convenience; failing to read the log for
                // it must never stop the app from opening.
                eprintln!("timer notification: could not derive timers: {error}");
                Vec::new()
            }
        }
    }

    /// Make the notifications match the open entries.
    ///
    /// Used after a sync round and after a profile change, where the app knows
    /// the entries may have moved but not which timer changed.
    pub fn sync_timer_notifications(&self, app: &tauri::AppHandle) {
        if let Err(error) = timer_notification::sync(app, &self.timers()) {
            eprintln!("timer notification: could not sync: {error}");
        }
    }

    /// The app is local-first: a local owner exists before anyone signs in to
    /// anything.
    ///
    /// No child is invented here. `ensure_baby` used to run at startup, which
    /// meant a log already had a baby called "Baby" by the time the UI could
    /// ask for one — so an intro screen was impossible. The owner is linked to
    /// a child only if one already exists.
    fn bootstrap(&self) -> Result<(), little_log_core::CoreError> {
        let repo = self.repo();
        if repo.count_caregivers()? == 0 {
            let mut owner = Caregiver::new("You", Role::Owner);
            owner.baby_id = repo.baby()?.and_then(|baby| baby.id);
            repo.save_caregiver(&owner)?;
        }
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    eprintln!("boot: run() entered");
    // reqwest comes in through iroh with `rustls-no-provider`, so a provider
    // must be installed before anything (the sync endpoint in `setup`) builds a
    // client. ring is what the Android build uses; see Cargo.toml.
    let _ = rustls::crypto::ring::default_provider().install_default();
    eprintln!("boot: rustls provider installed");

    tauri::Builder::default()
        // Android running-timer notifications (feed and sleep). A no-op on
        // desktop and iOS; see `timer_notification.rs`.
        .plugin(timer_notification::plugin())
        // The exact-alarm rendezvous schedule. Android-only; the UI hides the
        // card where it is unsupported.
        .plugin(rendezvous::plugin())
        // Export to file: the save dialog picks a path and grants the fs plugin
        // access to exactly that path, so no broad filesystem scope is needed.
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            eprintln!("boot: setup start");
            let state = AppState::initialise(app.handle())?;
            app.manage(state);
            eprintln!("boot: setup done");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::device_identity,
            commands::device_theme,
            commands::save_device_theme,
            commands::device_feeding_method,
            commands::save_device_feeding_method,
            commands::device_mood_schedule,
            commands::save_device_mood_schedule,
            commands::list_entries,
            commands::save_entry,
            commands::delete_entry,
            commands::list_babies,
            commands::current_baby,
            commands::create_baby,
            commands::save_baby,
            commands::set_current_baby,
            commands::list_caregivers,
            commands::create_invite,
            commands::request_join,
            commands::poll_join,
            commands::join_requests,
            commands::resolve_join,
            commands::export_csv,
            commands::delete_all,
            commands::save_photo,
            commands::photo_data_url,
            commands::save_baby_photo,
            commands::baby_photo_data_url,
            commands::take_widget_action,
            commands::sync_now,
            commands::sync_status,
            commands::remove_peer,
            commands::sync_log,
            commands::rendezvous_settings,
            commands::save_rendezvous_settings,
            commands::open_exact_alarm_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Little Log");
}
