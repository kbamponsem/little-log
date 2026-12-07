//! The app's sync service: a foreground manager and a rendezvous window.
//!
//! There are two ways a round runs:
//!
//! - **Foreground manager.** While the app process is alive, one endpoint and
//!   one accept loop stay up for the whole process. Opening the app, logging
//!   something and tapping "Sync now" enqueue a request; the manager coalesces
//!   them and runs one round at a time, dialing every peer concurrently.
//! - **Rendezvous.** When the app is closed, an Android exact alarm wakes both
//!   phones at the same UTC slot. The process binds an endpoint, accepts peers
//!   for the window, dials every peer with retries, then shuts down.
//!
//! Both paths share [`round::run_round`]'s per-peer rules and the state and log
//! files, so Settings tells the same story no matter which one ran.
//!
//! The log, the crypto and the anti-entropy exchange live in `little-log-core`
//! and `little-log-sync`; this module only decides *when* a round runs and how
//! failures are recorded.

mod journal;
mod rendezvous;
mod round;
mod service;
mod state;

pub use journal::{read_log, SyncLogEntry, SyncLogPeer};
pub use rendezvous::{run_rendezvous, RendezvousOutcome};
pub use service::{current_service, register, SyncService};
pub use state::{PeerSyncState, PeerSyncStatus, SyncStatus};

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Where the last round is kept so Settings still shows it after a restart.
pub(crate) const STATE_FILE: &str = "sync_state.json";

/// How long one peer gets for a connect plus exchange in the foreground.
#[cfg(not(test))]
pub(crate) const PEER_TIMEOUT: Duration = Duration::from_secs(20);

/// Tests use a shorter budget so a deliberately dead peer does not stall the
/// suite for twenty seconds.
#[cfg(test)]
pub(crate) const PEER_TIMEOUT: Duration = Duration::from_secs(2);

/// A round is a whole-household operation. The foreground worker and a
/// rendezvous that happens to start in the same process must not dial the same
/// peers at once.
static ROUND_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Held for the lifetime of one round; releasing it lets the next round start.
pub(crate) struct RoundGuard;

impl RoundGuard {
    pub(crate) fn acquire() -> Option<Self> {
        ROUND_ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }

    /// Wait for a running round to finish, then take the guard.
    ///
    /// Redeeming an invite has to pull history immediately, so it cannot skip a
    /// round the way a scheduled attempt can. A bounded wait keeps the command
    /// from hanging on a peer that never answers.
    pub(crate) fn acquire_waiting(timeout: Duration) -> Option<Self> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(guard) = Self::acquire() {
                return Some(guard);
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

impl Drop for RoundGuard {
    fn drop(&mut self) {
        ROUND_ACTIVE.store(false, Ordering::Release);
    }
}

/// What started a round, so the in-app log can tell a manual attempt from an
/// app-open catch-up, a widget write, or the Android rendezvous.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncTrigger {
    Foreground,
    Background,
    Join,
    Rendezvous,
}

impl SyncTrigger {
    /// Merge two coalesced requests, keeping the most user-visible reason.
    pub(crate) fn merge(self, other: Self) -> Self {
        match (self, other) {
            (Self::Join, _) | (_, Self::Join) => Self::Join,
            (Self::Foreground, _) | (_, Self::Foreground) => Self::Foreground,
            (Self::Rendezvous, _) | (_, Self::Rendezvous) => Self::Rendezvous,
            (Self::Background, Self::Background) => Self::Background,
        }
    }
}

/// What one completed round did, in terms the JNI bridge and the UI can report.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RoundOutcome {
    /// Peers this device knows about.
    pub peers: usize,
    /// Peers that completed an exchange.
    pub succeeded: usize,
    /// Peers that failed at least once this round.
    pub failed: usize,
    /// Events accepted from peers.
    pub received: usize,
    /// Events sent to peers.
    pub sent: usize,
    /// Events offered by a peer that could not be stored.
    pub rejected: usize,
}

pub(crate) fn state_path(database: &std::path::Path) -> std::path::PathBuf {
    database.with_file_name(STATE_FILE)
}

pub(crate) fn log_path(database: &std::path::Path) -> std::path::PathBuf {
    database.with_file_name(journal::LOG_FILE)
}

/// Build a log entry from the state a completed round left behind.
pub(crate) fn log_from_status(trigger: SyncTrigger, status: &SyncStatus, at: i64) -> SyncLogEntry {
    SyncLogEntry {
        at,
        trigger,
        received: status.received,
        sent: status.sent,
        rejected: status.rejected,
        count: 1,
        peers: status
            .peers
            .iter()
            .map(|peer| SyncLogPeer {
                peer_id: peer.peer_id.clone(),
                received: peer.received,
                sent: peer.sent,
                error: peer.error.clone(),
            })
            .collect(),
        error: status.error.clone(),
    }
}

/// Simulated devices for the engine tests.
///
/// A phone is a real SQLite database, a real device key and a real iroh
/// endpoint on loopback (`Relays::Disabled`). The transport is not mocked: the
/// tests exercise the same QUIC handshake, ALPN accept loop and anti-entropy
/// exchange the app uses, without an emulator or the Android install path.
#[cfg(test)]
pub(crate) mod test_support {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// A counter, not the clock: two tests creating a phone in the same
    /// microsecond must not share a database and race its migration.
    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

    pub(crate) fn unique_dir(prefix: &str) -> PathBuf {
        let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("little-log-{prefix}-{}-{id}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    use little_log_core::clock::Clock;
    use little_log_core::crypto::{DeviceKey, GroupKey};
    use little_log_core::model::{Entry, EntryKind};
    use little_log_core::Repo;
    use little_log_sync::{bind, encode_addr, serve, Endpoint, Relays, Router};

    pub(crate) struct Phone {
        pub database: PathBuf,
        pub repo: Repo,
        pub key: DeviceKey,
        pub clock: Clock,
        pub endpoint: Endpoint,
        pub router: Option<Router>,
        feed_count: u64,
    }

    impl Phone {
        pub(crate) async fn new(name: &str) -> Self {
            let dir = unique_dir(&format!("sim-{name}"));
            let database = dir.join("little-log.sqlite3");
            let repo = Repo::open(&database).unwrap();
            let key = repo.device_key().unwrap();
            let clock = repo.clock(key.id()).unwrap();
            let endpoint = bind(key.secret_bytes(), Relays::Disabled).await.unwrap();
            Self {
                database,
                repo,
                key,
                clock,
                endpoint,
                router: None,
                feed_count: 0,
            }
        }

        /// Start the accept loop, as the foreground manager and a rendezvous do.
        pub(crate) fn serve(&mut self) {
            self.router = Some(serve(self.endpoint.clone(), self.database.clone()));
        }

        /// Stop accepting, as an app process that Android killed would.
        pub(crate) fn stop_serving(&mut self) {
            self.router = None;
        }

        pub(crate) fn ticket(&self) -> String {
            encode_addr(&self.endpoint.addr())
        }

        pub(crate) fn create_baby(&mut self, name: &str) -> String {
            let baby = self
                .repo
                .create_baby(&self.key, &mut self.clock, name, "2026-02-14")
                .unwrap();
            baby.id.expect("a created baby has an id")
        }

        /// Give this phone the child's key, as accepting an invite does.
        pub(crate) fn join(&self, topic: &str, group: &GroupKey) {
            self.repo.save_group_key(topic, group).unwrap();
        }

        pub(crate) fn group_key(&self, topic: &str) -> GroupKey {
            self.repo
                .group_key(topic)
                .unwrap()
                .expect("the phone holds the child's key")
        }

        pub(crate) fn remember(&self, topic: &str, ticket: &str) {
            self.repo.save_peer(topic, ticket).unwrap();
        }

        pub(crate) fn feed(&mut self, topic: &str, note: &str) {
            let at = 1_760_000_000_000 + self.feed_count as i64 * 1_000;
            let mut entry = Entry::new(EntryKind::Feed, at);
            entry.baby_id = Some(topic.to_string());
            entry.note = Some(note.to_string());
            self.repo
                .record_new_entry(&self.key, &mut self.clock, &entry)
                .unwrap();
            self.feed_count += 1;
        }

        pub(crate) fn event_count(&self) -> usize {
            self.repo.log().count().unwrap() as usize
        }

        pub(crate) fn notes(&self) -> Vec<String> {
            let mut notes: Vec<String> = self
                .repo
                .entries()
                .unwrap()
                .into_iter()
                .filter_map(|entry| entry.note)
                .collect();
            notes.sort();
            notes
        }

        pub(crate) async fn close(mut self) {
            self.router = None;
            self.endpoint.close().await;
            drop(self.repo);
            let _ = std::fs::remove_dir_all(self.database.parent().unwrap());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_round_cannot_take_the_guard() {
        let Some(guard) = RoundGuard::acquire_waiting(Duration::from_secs(5)) else {
            panic!("the guard was never released");
        };
        assert!(
            RoundGuard::acquire().is_none(),
            "two rounds must not overlap"
        );
        drop(guard);
        assert!(
            RoundGuard::acquire_waiting(Duration::from_secs(5)).is_some(),
            "dropping the guard lets the next round start"
        );
    }

    #[test]
    fn coalesced_triggers_keep_the_most_visible_reason() {
        assert_eq!(
            SyncTrigger::Background.merge(SyncTrigger::Foreground),
            SyncTrigger::Foreground
        );
        assert_eq!(
            SyncTrigger::Foreground.merge(SyncTrigger::Join),
            SyncTrigger::Join
        );
        assert_eq!(
            SyncTrigger::Rendezvous.merge(SyncTrigger::Background),
            SyncTrigger::Rendezvous
        );
    }

    #[test]
    fn a_log_entry_carries_the_round_totals() {
        let status = SyncStatus {
            received: 3,
            sent: 4,
            rejected: 1,
            error: None,
            ..SyncStatus::default()
        };
        let entry = log_from_status(SyncTrigger::Rendezvous, &status, 100);
        assert_eq!(entry.at, 100);
        assert_eq!(entry.received, 3);
        assert_eq!(entry.sent, 4);
        assert_eq!(entry.rejected, 1);
        assert_eq!(entry.count, 1);
    }
}
