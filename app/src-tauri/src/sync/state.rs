//! What Settings shows about the last round.
//!
//! The file is a projection of the peers table plus the last outcome: the table
//! stays the source of truth for *who* a peer is, and this file adds what the
//! last attempt did. Transient fields (`running`, `Syncing`) are cleared when
//! the file is read or written, so a process that died mid-round never leaves
//! the UI spinning.

use std::path::Path;
use std::sync::Mutex;

use little_log_sync::{decode_addr, SyncReport};
use serde::{Deserialize, Serialize};

/// How one peer's last attempt went.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeerSyncState {
    #[default]
    Idle,
    Syncing,
    Ok,
    Error,
}

/// One device this log knows how to reach.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PeerSyncStatus {
    /// The stored ticket, so an undecodable address can still be shown.
    pub addr: String,
    /// The peer's device id, when the ticket decodes.
    #[serde(default)]
    pub peer_id: Option<String>,
    #[serde(default)]
    pub state: PeerSyncState,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
    /// When this peer was last tried, whether or not it answered.
    #[serde(default)]
    pub last_attempt_at: Option<i64>,
    /// How many rounds in a row ended in an error for this peer.
    #[serde(default)]
    pub consecutive_failures: u32,
    /// What this peer moved in the last completed round.
    #[serde(default)]
    pub received: usize,
    #[serde(default)]
    pub sent: usize,
    #[serde(default)]
    pub error: Option<String>,
}

impl PeerSyncStatus {
    pub(crate) fn idle(addr: String) -> Self {
        let peer_id = decode_addr(&addr).ok().map(|addr| addr.id.to_string());
        Self {
            addr,
            peer_id,
            state: PeerSyncState::Idle,
            last_synced_at: None,
            last_attempt_at: None,
            consecutive_failures: 0,
            received: 0,
            sent: 0,
            error: None,
        }
    }
}

/// What the Settings sync card shows.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SyncStatus {
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
    /// Totals for the last completed round.
    #[serde(default)]
    pub received: usize,
    #[serde(default)]
    pub sent: usize,
    /// Events the last round could not store.
    #[serde(default)]
    pub rejected: usize,
    #[serde(default)]
    pub peers: Vec<PeerSyncStatus>,
    #[serde(default)]
    pub error: Option<String>,
}

impl SyncStatus {
    /// No endpoint on this device: still show the peers we know about.
    pub fn stopped(addrs: Vec<String>) -> Self {
        Self {
            running: false,
            last_synced_at: None,
            received: 0,
            sent: 0,
            rejected: 0,
            peers: addrs.into_iter().map(PeerSyncStatus::idle).collect(),
            error: Some("Peer sync is not running on this device.".to_string()),
        }
    }

    /// Read the last completed round, tolerating a missing or corrupt file.
    pub(crate) fn load(path: &Path) -> Self {
        let mut status: Self = std::fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        status.clear_transient();
        status
    }

    pub(crate) fn save(&self, path: &Path) -> std::io::Result<()> {
        let mut snapshot = self.clone();
        snapshot.clear_transient();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let text = serde_json::to_string_pretty(&snapshot)
            .unwrap_or_else(|_| "{\"running\":false,\"peers\":[]}".to_string());
        std::fs::write(path, text)
    }

    fn clear_transient(&mut self) {
        self.running = false;
        for peer in &mut self.peers {
            if peer.state == PeerSyncState::Syncing {
                peer.state = PeerSyncState::Idle;
            }
        }
    }

    /// Replace the peer list with the database's, keeping what the last round
    /// learned about addresses that are still known.
    pub(crate) fn reconcile(&mut self, addrs: Vec<String>) {
        let mut peers = Vec::with_capacity(addrs.len());
        for addr in addrs {
            let mut peer = self
                .peers
                .iter()
                .find(|peer| peer.addr == addr)
                .cloned()
                .unwrap_or_else(|| PeerSyncStatus::idle(addr));
            // A peer removed and re-added must not keep a stale spinner.
            if peer.state == PeerSyncState::Syncing {
                peer.state = PeerSyncState::Idle;
            }
            peers.push(peer);
        }
        peers.sort_by(|a, b| a.peer_id.cmp(&b.peer_id).then_with(|| a.addr.cmp(&b.addr)));
        self.peers = peers;
    }

    /// Mark every known peer as being tried. Called before the dials start, so
    /// the UI can show progress instead of a single spinner.
    pub(crate) fn mark_running(&mut self, addrs: &[String]) {
        self.running = true;
        self.received = 0;
        self.sent = 0;
        self.rejected = 0;
        self.error = None;
        self.reconcile(addrs.to_vec());
        for peer in &mut self.peers {
            peer.state = PeerSyncState::Syncing;
            peer.error = None;
        }
    }
}

/// Fold a round's per-peer outcomes into the status shown by Settings.
pub(crate) fn apply_outcomes(
    status: &mut SyncStatus,
    peers: &[String],
    outcomes: &[(String, Result<SyncReport, String>)],
    now: i64,
) {
    status.running = false;
    status.received = 0;
    status.sent = 0;
    status.rejected = 0;
    status.reconcile(peers.to_vec());

    let mut successes = 0;
    let mut failures = 0;
    for (addr, outcome) in outcomes {
        let Some(peer) = status.peers.iter_mut().find(|peer| peer.addr == *addr) else {
            continue;
        };
        peer.last_attempt_at = Some(now);
        match outcome {
            Ok(report) => {
                successes += 1;
                peer.state = PeerSyncState::Ok;
                peer.last_synced_at = Some(now);
                peer.consecutive_failures = 0;
                peer.received = report.received;
                peer.sent = report.sent;
                peer.error = None;
                status.received += report.received;
                status.sent += report.sent;
                status.rejected += report.rejected;
            }
            Err(error) => {
                failures += 1;
                peer.state = PeerSyncState::Error;
                peer.consecutive_failures = peer.consecutive_failures.saturating_add(1);
                peer.received = 0;
                peer.sent = 0;
                peer.error = Some(error.clone());
            }
        }
    }

    // A round with no peers is not a successful sync; it simply has nothing to
    // say. A round where every peer failed keeps the previous timestamp.
    if successes > 0 {
        status.last_synced_at = Some(now);
    }
    status.error = (failures > 0).then(|| {
        if failures == 1 {
            "One peer could not be reached.".to_string()
        } else {
            format!("{failures} peers could not be reached.")
        }
    });
}

/// Save a status without holding its lock across the file write.
pub(crate) fn persist(path: &Path, status: &Mutex<SyncStatus>) {
    let snapshot = status
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    if let Err(error) = snapshot.save(path) {
        eprintln!("sync: could not save state: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(received: usize, sent: usize) -> SyncReport {
        SyncReport {
            received,
            sent,
            rejected: 0,
            truncated: false,
        }
    }

    #[test]
    fn a_dead_round_does_not_leave_a_spinner() {
        let mut status = SyncStatus {
            running: true,
            last_synced_at: Some(42),
            peers: vec![PeerSyncStatus {
                state: PeerSyncState::Syncing,
                ..PeerSyncStatus::idle("ticket".into())
            }],
            ..SyncStatus::default()
        };
        status.clear_transient();
        assert!(!status.running);
        assert_eq!(status.peers[0].state, PeerSyncState::Idle);
    }

    #[test]
    fn one_reachable_peer_marks_the_round_synced() {
        let peers = vec!["a".to_string(), "b".to_string()];
        let outcomes = vec![
            ("a".to_string(), Ok(report(3, 4))),
            ("b".to_string(), Err("offline".to_string())),
        ];
        let mut status = SyncStatus::default();

        apply_outcomes(&mut status, &peers, &outcomes, 100);

        assert_eq!(status.last_synced_at, Some(100));
        assert_eq!(status.received, 3);
        assert_eq!(status.sent, 4);
        assert_eq!(status.peers[0].state, PeerSyncState::Ok);
        assert_eq!(status.peers[1].state, PeerSyncState::Error);
        assert_eq!(status.peers[1].consecutive_failures, 1);
        assert_eq!(
            status.error.as_deref(),
            Some("One peer could not be reached.")
        );
    }

    #[test]
    fn a_round_nobody_answered_keeps_the_previous_timestamp() {
        let peers = vec!["a".to_string()];
        let outcomes = vec![("a".to_string(), Err("offline".to_string()))];
        let mut status = SyncStatus {
            last_synced_at: Some(7),
            ..SyncStatus::default()
        };

        apply_outcomes(&mut status, &peers, &outcomes, 100);

        assert_eq!(status.last_synced_at, Some(7));
        assert_eq!(status.peers[0].consecutive_failures, 1);
    }

    #[test]
    fn a_later_success_resets_the_failure_streak() {
        let peers = vec!["a".to_string()];
        let mut status = SyncStatus::default();
        apply_outcomes(
            &mut status,
            &peers,
            &[("a".to_string(), Err("offline".to_string()))],
            1,
        );
        assert_eq!(status.peers[0].consecutive_failures, 1);

        apply_outcomes(
            &mut status,
            &peers,
            &[("a".to_string(), Ok(report(1, 0)))],
            2,
        );
        assert_eq!(status.peers[0].consecutive_failures, 0);
        assert_eq!(status.peers[0].state, PeerSyncState::Ok);
    }

    #[test]
    fn the_status_round_trips_through_a_file() {
        let dir =
            std::env::temp_dir().join(format!("little-log-sync-state-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sync_state.json");
        let status = SyncStatus {
            last_synced_at: Some(42),
            received: 3,
            sent: 4,
            rejected: 1,
            peers: vec![PeerSyncStatus {
                state: PeerSyncState::Ok,
                ..PeerSyncStatus::idle("ticket".into())
            }],
            ..SyncStatus::default()
        };
        status.save(&path).unwrap();
        let loaded = SyncStatus::load(&path);
        assert_eq!(loaded.last_synced_at, Some(42));
        assert_eq!(loaded.rejected, 1);
        assert_eq!(loaded.peers.len(), 1);
        assert!(!loaded.running);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
