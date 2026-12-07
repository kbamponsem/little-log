//! The Android rendezvous schedule, as seen from Rust.
//!
//! The schedule itself belongs to Android: AlarmManager owns the slot, the
//! foreground service owns the wake lock, and SharedPreferences is where the
//! receiver can read the toggle without opening SQLite. This module is only the
//! bridge the Settings screen calls, so it can show and change the same values.
//!
//! On desktop and iOS there is no rendezvous; the helpers report unsupported and
//! the UI hides the card.

#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use serde::{Deserialize, Serialize};

#[cfg(not(target_os = "android"))]
use tauri::{plugin::TauriPlugin, Runtime};
#[cfg(target_os = "android")]
use tauri::{
    plugin::{PluginHandle, TauriPlugin},
    AppHandle, Manager, Runtime,
};

/// The smallest interval Android's Doze exact-alarm limit allows.
pub const MIN_INTERVAL_MINUTES: u32 = 9;

/// The schedule Settings shows and edits.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RendezvousSettings {
    /// False on desktop and iOS, where the card is hidden.
    pub supported: bool,
    /// Off by default: a wake-up every fifteen minutes is a choice.
    pub enabled: bool,
    pub interval_minutes: u32,
    /// Whether Android will grant an exact slot. False is not fatal: the
    /// scheduler falls back to an inexact alarm.
    pub exact_alarm_allowed: bool,
    /// The next slot, epoch millis, when one is scheduled.
    #[serde(default)]
    pub next_at: Option<i64>,
    pub min_interval_minutes: u32,
}

impl RendezvousSettings {
    pub fn unsupported() -> Self {
        Self {
            supported: false,
            enabled: false,
            interval_minutes: 15,
            exact_alarm_allowed: false,
            next_at: None,
            min_interval_minutes: MIN_INTERVAL_MINUTES,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavePayload {
    enabled: bool,
    interval_minutes: u32,
}

/// The registered Android plugin handle, kept in Tauri's managed state.
#[cfg(target_os = "android")]
pub struct RendezvousSchedule<R: Runtime>(PluginHandle<R>);

/// Register the Kotlin `app.littlelog.sync.RendezvousPlugin` class.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    #[allow(unused_mut)]
    let mut builder = tauri::plugin::Builder::new("rendezvous");
    #[cfg(target_os = "android")]
    {
        builder = builder.setup(|app, api| {
            let handle = api.register_android_plugin("app.littlelog.sync", "RendezvousPlugin")?;
            app.manage(RendezvousSchedule(handle));
            Ok(())
        });
    }
    builder.build()
}

/// Read the current schedule and whether exact alarms are allowed.
#[cfg(target_os = "android")]
pub fn settings<R: Runtime>(app: &AppHandle<R>) -> Result<RendezvousSettings, String> {
    call(app, "getSettings", &serde_json::json!({}))
}

/// Save the toggle and interval, then reschedule or cancel the alarm.
#[cfg(target_os = "android")]
pub fn save<R: Runtime>(
    app: &AppHandle<R>,
    enabled: bool,
    interval_minutes: u32,
) -> Result<RendezvousSettings, String> {
    call(
        app,
        "saveSettings",
        &SavePayload {
            enabled,
            interval_minutes: interval_minutes.max(MIN_INTERVAL_MINUTES),
        },
    )
}

/// Open Android's "Alarms & reminders" screen for this app.
#[cfg(target_os = "android")]
pub fn open_exact_alarm_settings<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let _: serde_json::Value = call(app, "openExactAlarmSettings", &serde_json::json!({}))?;
    Ok(())
}

#[cfg(target_os = "android")]
fn call<R: Runtime, T: Serialize, O: serde::de::DeserializeOwned>(
    app: &AppHandle<R>,
    command: &str,
    payload: &T,
) -> Result<O, String> {
    let Some(plugin) = app.try_state::<RendezvousSchedule<R>>() else {
        return Err("the rendezvous schedule is not available".to_string());
    };
    plugin
        .0
        .run_mobile_plugin::<O>(command, payload)
        .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "android"))]
pub fn settings<R: Runtime>(_: &tauri::AppHandle<R>) -> Result<RendezvousSettings, String> {
    Ok(RendezvousSettings::unsupported())
}

#[cfg(not(target_os = "android"))]
pub fn save<R: Runtime>(
    _: &tauri::AppHandle<R>,
    _: bool,
    _: u32,
) -> Result<RendezvousSettings, String> {
    Ok(RendezvousSettings::unsupported())
}

#[cfg(not(target_os = "android"))]
pub fn open_exact_alarm_settings<R: Runtime>(_: &tauri::AppHandle<R>) -> Result<(), String> {
    Ok(())
}
