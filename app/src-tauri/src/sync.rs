//! The app's sync service: one endpoint, one runtime, rounds on demand.
//!
//! There is no server: this device listens for peers while the app is open and
//! dials the peers it has been told about (from the invites it redeemed)
//! whenever the app opens or something is logged. On Android, WorkManager also
//! wakes a headless process every 15 minutes, so a feed logged on one phone
//! reaches the other even when neither app is open. A round is idempotent, so
//! syncing more often than necessary costs nothing but a little traffic.
//!
//! Failure is never fatal: a device with no network is still a working log, so
//! every entry point here degrades to "did nothing" rather than an error the UI
//! has to handle. The scheduled path reports a failed round to WorkManager so
//! it can retry with backoff, while the foreground path simply leaves the last
//! status in place.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

use little_log_core::timer::active_timers;
use little_log_core::validate::now_millis;
use little_log_core::{CoreError, Repo};
use little_log_sync::{
    bind, decode_addr, dialable_addr, encode_addr, join_once, serve, sync_once, Endpoint, Relays,
    Router, SyncReport,
};
use serde::{Deserialize, Serialize};
use tokio::runtime::Runtime;

use crate::timer_notification;

/// Where the completed round's status is kept so Settings still shows the last
/// sync after the process that ran it has gone away.
const STATE_FILE: &str = "sync_state.json";

/// The bounded, human-readable history behind the in-app sync log.
const LOG_FILE: &str = "sync_log.jsonl";
const LOG_LIMIT: usize = 50;

/// A round is a whole-household operation. Both the foreground dispatcher and
/// the headless WorkManager path take this guard, so they can never dial the
/// same peers at once. WorkManager runs in the app process, so a process-wide
/// flag is enough; if the app is gone there is no foreground round to collide
/// with.
static ROUND_ACTIVE: AtomicBool = AtomicBool::new(false);

/// The live service, when the app is open. The headless path reuses its
/// endpoint instead of binding a second endpoint with the same identity.
static LIVE_SERVICE: OnceLock<Mutex<Weak<SyncService>>> = OnceLock::new();

fn live_service() -> &'static Mutex<Weak<SyncService>> {
    LIVE_SERVICE.get_or_init(|| Mutex::new(Weak::new()))
}

fn current_service() -> Option<Arc<SyncService>> {
    live_service()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .upgrade()
}

/// Register the running service so a scheduled round can borrow its endpoint.
pub fn register(service: &Arc<SyncService>) {
    let mut slot = live_service()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Arc::downgrade(service);
}

/// The state file that belongs beside the database it describes.
fn state_path(database: &Path) -> PathBuf {
    database.with_file_name(STATE_FILE)
}

/// The log file that belongs beside the database it describes.
fn log_path(database: &Path) -> PathBuf {
    database.with_file_name(LOG_FILE)
}

/// Held for the lifetime of one round; releasing it lets the next round start.
struct RoundGuard;

impl RoundGuard {
    fn acquire() -> Option<Self> {
        ROUND_ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }

    /// Wait for a running round to finish, then take the guard.
    ///
    /// Accepting an invite has to pull history immediately, so it cannot just
    /// skip a round the way a scheduled attempt can. A bounded wait keeps the
    /// foreground command from hanging on a peer that never answers.
    fn acquire_waiting(timeout: Duration) -> Option<Self> {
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

/// What a headless (WorkManager) round did, in terms the JNI bridge can report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HeadlessOutcome {
    /// The round ran and reached at least one peer.
    Synced,
    /// There was nothing to dial.
    NoPeers,
    /// A foreground round already owns the peers; this is not an error.
    Busy,
    /// Every peer that was tried failed, or the round could not start.
    Failed,
}

/// What started a round, so the in-app log can distinguish a manual/open sync
/// from the Android schedule.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncTrigger {
    Foreground,
    Background,
    Join,
}

/// One peer's result inside a logged round.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SyncLogPeer {
    #[serde(default)]
    pub peer_id: Option<String>,
    #[serde(default)]
    pub received: usize,
    #[serde(default)]
    pub sent: usize,
    #[serde(default)]
    pub error: Option<String>,
}

/// One completed sync round, as shown by Settings → View log.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SyncLogEntry {
    /// When the round finished, epoch millis.
    pub at: i64,
    pub trigger: SyncTrigger,
    #[serde(default)]
    pub received: usize,
    #[serde(default)]
    pub sent: usize,
    #[serde(default)]
    pub peers: Vec<SyncLogPeer>,
    #[serde(default)]
    pub error: Option<String>,
}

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
    /// What this peer moved in the last completed round.
    #[serde(default)]
    pub received: usize,
    #[serde(default)]
    pub sent: usize,
    #[serde(default)]
    pub error: Option<String>,
}

impl PeerSyncStatus {
    fn idle(addr: String) -> Self {
        let peer_id = decode_addr(&addr).ok().map(|addr| addr.id.to_string());
        Self {
            addr,
            peer_id,
            state: PeerSyncState::Idle,
            last_synced_at: None,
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
            peers: addrs.into_iter().map(PeerSyncStatus::idle).collect(),
            error: Some("Peer sync is not running on this device.".to_string()),
        }
    }

    /// Read the last completed round, tolerating a missing or corrupt file.
    ///
    /// Transient fields are cleared: a process that died mid-round must not
    /// leave Settings spinning on a round nobody is running.
    fn load(path: &Path) -> Self {
        let mut status: Self = std::fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        status.running = false;
        for peer in &mut status.peers {
            if peer.state == PeerSyncState::Syncing {
                peer.state = PeerSyncState::Idle;
            }
        }
        status
    }

    fn save(&self, path: &Path) -> std::io::Result<()> {
        let mut snapshot = self.clone();
        snapshot.running = false;
        for peer in &mut snapshot.peers {
            if peer.state == PeerSyncState::Syncing {
                peer.state = PeerSyncState::Idle;
            }
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let text = serde_json::to_string_pretty(&snapshot)
            .unwrap_or_else(|_| "{\"running\":false,\"peers\":[]}".to_string());
        std::fs::write(path, text)
    }
}

/// Save a status without holding its lock across the file write.
fn persist_status(path: &Path, status: &Mutex<SyncStatus>) {
    let snapshot = status
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    if let Err(error) = snapshot.save(path) {
        eprintln!("sync: could not save state: {error}");
    }
}

/// Fold a round's per-peer outcomes into the status shown by Settings.
fn apply_outcomes(
    status: &mut SyncStatus,
    peers: &[String],
    outcomes: &[(String, std::result::Result<SyncReport, String>)],
    now: i64,
) {
    status.received = 0;
    status.sent = 0;
    status.peers = peers.iter().cloned().map(PeerSyncStatus::idle).collect();

    let mut successes = 0;
    let mut failures = 0;
    for (addr, outcome) in outcomes {
        let Some(peer) = status.peers.iter_mut().find(|peer| peer.addr == *addr) else {
            continue;
        };
        match outcome {
            Ok(report) => {
                successes += 1;
                peer.state = PeerSyncState::Ok;
                peer.last_synced_at = Some(now);
                peer.received = report.received;
                peer.sent = report.sent;
                peer.error = None;
                status.received += report.received;
                status.sent += report.sent;
            }
            Err(error) => {
                failures += 1;
                peer.state = PeerSyncState::Error;
                peer.error = Some(error.clone());
            }
        }
    }

    // A round with no peers is vacuously complete; a round where every peer
    // failed is not, so the previous timestamp stays put.
    if successes > 0 || peers.is_empty() {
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

/// Build a log entry from the state a completed round left behind.
fn log_from_status(trigger: SyncTrigger, status: &SyncStatus, at: i64) -> SyncLogEntry {
    SyncLogEntry {
        at,
        trigger,
        received: status.received,
        sent: status.sent,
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

/// Append one round and keep the file to the newest [`LOG_LIMIT`] entries.
fn append_log(path: &Path, entry: &SyncLogEntry) {
    if let Err(error) = append_log_file(path, entry) {
        eprintln!("sync log: could not append: {error}");
    }
}

fn append_log_file(path: &Path, entry: &SyncLogEntry) -> std::io::Result<()> {
    let mut lines: Vec<String> = std::fs::read_to_string(path)
        .map(|text| {
            text.lines()
                .filter(|line| !line.trim().is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let line = serde_json::to_string(entry).map_err(std::io::Error::other)?;
    lines.push(line);
    if lines.len() > LOG_LIMIT {
        lines.drain(0..lines.len() - LOG_LIMIT);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut text = lines.join("\n");
    text.push('\n');
    std::fs::write(path, text)
}

/// Read the stored rounds, newest first. Corrupt lines are skipped.
pub fn read_log(database: &Path) -> Result<Vec<SyncLogEntry>, CoreError> {
    let path = log_path(database);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(CoreError::io(path.display().to_string(), error)),
    };
    let mut entries: Vec<SyncLogEntry> = text
        .lines()
        .filter_map(|line| serde_json::from_str(line.trim()).ok())
        .collect();
    entries.reverse();
    Ok(entries)
}

/// The app's peer sync, or the reason it is not running.
pub struct SyncService {
    runtime: Runtime,
    endpoint: Endpoint,
    database: PathBuf,
    /// Where the last completed round is remembered across process restarts.
    state_path: PathBuf,
    /// Where completed rounds are appended for the in-app log.
    log_path: PathBuf,
    /// Used to refresh the Android timer notifications when a round changes the
    /// open entries (a timer started or stopped on another device).
    app: tauri::AppHandle,
    /// Shared with the background rounds and read by the Settings screen.
    status: Arc<Mutex<SyncStatus>>,
    /// Held so the accept loop lives as long as the service does.
    _router: Router,
}

impl SyncService {
    /// Bind this device's endpoint and start accepting peers.
    ///
    /// `secret` is the device key: the same key that signs events, handed to
    /// iroh so a peer's identity *is* the identity on its events.
    pub fn start(
        secret: [u8; 32],
        database: PathBuf,
        app: tauri::AppHandle,
    ) -> Result<Self, CoreError> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|error| CoreError::data(format!("could not start sync runtime: {error}")))?;
        eprintln!("sync: runtime built");

        // Both inside the runtime: `serve` starts the accept loop with
        // `tokio::task::spawn`, and Tauri's setup thread has no runtime in
        // context, so spawning there aborts the process.
        eprintln!("sync: binding endpoint");
        let (endpoint, router) = runtime.block_on(async {
            let endpoint = bind(secret, Relays::Enabled).await?;
            eprintln!("sync: bound");
            let router = serve(endpoint.clone(), database.clone());
            eprintln!("sync: router serving");
            Ok::<_, little_log_core::CoreError>((endpoint, router))
        })?;

        let state_path = state_path(&database);
        let log_path = log_path(&database);
        let status = SyncStatus::load(&state_path);

        Ok(Self {
            runtime,
            endpoint,
            database,
            state_path,
            log_path,
            app,
            status: Arc::new(Mutex::new(status)),
            _router: router,
        })
    }

    /// Mirror the open entries onto the Android timer notifications.
    ///
    /// A sync round can start or stop a timer on the other device, so the set
    /// after the round is what matters, not a guess about which entry moved.
    fn refresh_timers(&self) {
        let timers = match Repo::open(&self.database).and_then(|repo| active_timers(&repo)) {
            Ok(timers) => timers,
            Err(error) => {
                eprintln!("timer notification: could not read open entries: {error}");
                return;
            }
        };
        if let Err(error) = timer_notification::sync(&self.app, &timers) {
            eprintln!("timer notification: could not sync after a round: {error}");
        }
    }

    /// This device's address, as an invite carries it.
    ///
    /// Waits for a relay connection first: a ticket minted before the endpoint
    /// is online can lack a relay URL and be unreachable from another network.
    pub fn ticket(&self) -> String {
        eprintln!("sync: ticket start");
        let ticket = self
            .runtime
            .block_on(async { encode_addr(&dialable_addr(&self.endpoint).await) });
        eprintln!("sync: ticket done");
        ticket
    }

    /// This device's peer id, for diagnostics.
    pub fn peer_id(&self) -> String {
        little_log_sync::peer_id(&self.endpoint)
    }

    /// A round with one peer, waited for. Used when redeeming an invite, where
    /// the caller wants to know whether the history actually arrived.
    pub fn sync_with(&self, addr: &str) -> Result<little_log_sync::SyncReport, CoreError> {
        eprintln!("sync: sync_with start");
        let addr = decode_addr(addr)?;
        // This is a foreground round too: accepting an invite must not race the
        // scheduler against the same peer.
        let _round = RoundGuard::acquire_waiting(Duration::from_secs(15))
            .ok_or_else(|| CoreError::invalid("a sync round is still running"))?;
        let peer_id = addr.id.to_string();
        let database = self.database.clone();
        let endpoint = self.endpoint.clone();
        let report = self.runtime.block_on(async move {
            let mut repo = Repo::open(&database)?;
            let topics = repo.topics()?;
            sync_once(&endpoint, addr, &mut repo, &topics).await
        });
        let at = now_millis();
        let entry = match &report {
            Ok(report) => SyncLogEntry {
                at,
                trigger: SyncTrigger::Join,
                received: report.received,
                sent: report.sent,
                peers: vec![SyncLogPeer {
                    peer_id: Some(peer_id),
                    received: report.received,
                    sent: report.sent,
                    error: None,
                }],
                error: None,
            },
            Err(error) => SyncLogEntry {
                at,
                trigger: SyncTrigger::Join,
                received: 0,
                sent: 0,
                peers: vec![SyncLogPeer {
                    peer_id: Some(peer_id),
                    received: 0,
                    sent: 0,
                    error: Some(error.to_string()),
                }],
                error: Some(error.to_string()),
            },
        };
        append_log(&self.log_path, &entry);
        eprintln!("sync: sync_with done");
        // The invite acceptance pulls history that can include a running timer.
        self.refresh_timers();
        report
    }

    /// Ask the inviter whether this device may join, waited for.
    ///
    /// One ask, not a wait: somebody on the other side has to decide, so the
    /// answer is usually "still waiting" and the caller asks again.
    pub fn ask_to_join(
        &self,
        invite: &little_log_core::invite::Invite,
        device: &str,
    ) -> Result<little_log_sync::JoinReply, CoreError> {
        eprintln!("sync: ask_to_join start");
        let addr = decode_addr(&invite.addr)?;
        let endpoint = self.endpoint.clone();
        let invite = invite.clone();
        let device = device.to_string();
        // Tell the host where to reach us too, so its peer list is not empty
        // and either side can start the next round.
        let self_addr = encode_addr(&self.endpoint.addr());
        let reply = self.runtime.block_on(async move {
            join_once(&endpoint, addr, &invite, &device, &self_addr).await
        });
        eprintln!("sync: ask_to_join done");
        reply
    }

    /// A snapshot for the UI. Peers come from the database as well, so a newly
    /// remembered invite shows up before the first round touches it.
    pub fn snapshot(&self) -> SyncStatus {
        let mut status = self.lock_status().clone();
        if let Ok(repo) = Repo::open(&self.database) {
            if let Ok(addrs) = repo.peers() {
                // The address book is the source of truth; a peer removed while
                // the process was gone must not linger from the saved status.
                status.peers.retain(|peer| addrs.contains(&peer.addr));
                for addr in addrs {
                    if !status.peers.iter().any(|peer| peer.addr == addr) {
                        status.peers.push(PeerSyncStatus::idle(addr));
                    }
                }
            }
        }
        status
            .peers
            .sort_by(|a, b| a.peer_id.cmp(&b.peer_id).then_with(|| a.addr.cmp(&b.addr)));
        status
    }

    fn lock_status(&self) -> std::sync::MutexGuard<'_, SyncStatus> {
        self.status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Append whatever the current status says. Used by the foreground paths,
    /// which already keep the status in memory; headless rounds build the same
    /// entry from their own copy.
    fn log_current(&self, trigger: SyncTrigger) {
        let at = now_millis();
        let entry = {
            let status = self.lock_status();
            log_from_status(trigger, &status, at)
        };
        append_log(&self.log_path, &entry);
    }

    /// A round with every peer this device knows, in the background.
    ///
    /// Deliberately not awaited: a slow or absent peer must not hold up logging
    /// a nappy. Each round converges whatever it can, and the next one re-asks.
    ///
    /// Takes the same round guard as the headless path. A scheduled round that
    /// happens to run while the app is open either uses this service's endpoint
    /// through [`SyncService::sync_blocking`] or backs off; it never dials a
    /// peer that a foreground round is already talking to.
    pub fn sync_in_background(self: &Arc<Self>) {
        let Some(round) = RoundGuard::acquire() else {
            return;
        };
        let database = self.database.clone();
        let endpoint = self.endpoint.clone();
        let state_path = self.state_path.clone();
        let log_file = self.log_path.clone();

        let peers = match Repo::open(&database).and_then(|repo| repo.peers()) {
            Ok(peers) => peers,
            Err(error) => {
                eprintln!("sync: could not list peers: {error}");
                let mut status = self.lock_status();
                status.running = false;
                status.received = 0;
                status.sent = 0;
                status.peers.clear();
                status.error = Some(error.to_string());
                drop(status);
                persist_status(&state_path, &self.status);
                self.log_current(SyncTrigger::Foreground);
                return;
            }
        };

        {
            let mut status = self.lock_status();
            if status.running {
                return;
            }
            status.running = true;
            status.received = 0;
            status.sent = 0;
            status.error = None;
            status.peers = peers.iter().cloned().map(PeerSyncStatus::idle).collect();
            for peer in &mut status.peers {
                peer.state = PeerSyncState::Syncing;
            }
        }

        if peers.is_empty() {
            {
                let mut status = self.lock_status();
                status.running = false;
                status.last_synced_at = Some(now_millis());
            }
            self.log_current(SyncTrigger::Foreground);
            persist_status(&state_path, &self.status);
            return;
        }

        // One guard shared by every peer task: the round ends when the last
        // clone is dropped, which is also when the status below is persisted.
        let round = Arc::new(round);
        let pending = Arc::new(AtomicUsize::new(peers.len()));
        for addr in peers {
            let database = database.clone();
            let endpoint = endpoint.clone();
            let status = self.status.clone();
            let state_path = state_path.clone();
            let log_file = log_file.clone();
            let pending = pending.clone();
            let app = self.app.clone();
            let round = round.clone();

            self.runtime.spawn(async move {
                let outcome: Result<SyncReport, String> = async {
                    let mut repo = Repo::open(&database).map_err(|error| error.to_string())?;
                    let topics = repo.topics().map_err(|error| error.to_string())?;
                    let addr = decode_addr(&addr).map_err(|error| error.to_string())?;
                    sync_once(&endpoint, addr, &mut repo, &topics)
                        .await
                        .map_err(|error| error.to_string())
                }
                .await;

                let now = now_millis();
                {
                    let mut status = status
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if let Some(peer) = status.peers.iter_mut().find(|peer| peer.addr == addr) {
                        match &outcome {
                            Ok(report) => {
                                peer.state = PeerSyncState::Ok;
                                peer.last_synced_at = Some(now);
                                peer.received = report.received;
                                peer.sent = report.sent;
                                peer.error = None;
                                status.received += report.received;
                                status.sent += report.sent;
                            }
                            Err(error) => {
                                peer.state = PeerSyncState::Error;
                                peer.error = Some(error.clone());
                            }
                        }
                    }
                }

                // The last peer to finish closes the round, so the UI can stop
                // showing a spinner even when one peer was unreachable.
                if pending.fetch_sub(1, Ordering::SeqCst) == 1 {
                    // Every peer is done, so the log now has whatever timers the
                    // other devices started or stopped. Re-derive the set rather
                    // than trying to diff the round.
                    if let Ok(timers) = Repo::open(&database).and_then(|repo| active_timers(&repo))
                    {
                        if let Err(error) = timer_notification::sync(&app, &timers) {
                            eprintln!("timer notification: after sync: {error}");
                        }
                    }

                    {
                        let mut status = status
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        status.running = false;
                        status.last_synced_at = Some(now);
                        let failed = status
                            .peers
                            .iter()
                            .filter(|peer| peer.state == PeerSyncState::Error)
                            .count();
                        status.error = (failed > 0).then(|| {
                            if failed == 1 {
                                "One peer could not be reached.".to_string()
                            } else {
                                format!("{failed} peers could not be reached.")
                            }
                        });
                    }
                    let entry = {
                        let status = status
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        log_from_status(SyncTrigger::Foreground, &status, now)
                    };
                    append_log(&log_file, &entry);
                    persist_status(&state_path, &status);
                }

                drop(round);
            });
        }
    }

    /// A full round with every known peer, waited for.
    ///
    /// This is what a WorkManager worker calls when the app process is already
    /// alive: it borrows the live endpoint, updates the same status the UI
    /// polls, and returns a code the worker can turn into success or retry.
    pub fn sync_blocking(&self) -> HeadlessOutcome {
        let Some(_round) = RoundGuard::acquire() else {
            return HeadlessOutcome::Busy;
        };

        let peers = match Repo::open(&self.database).and_then(|repo| repo.peers()) {
            Ok(peers) => peers,
            Err(error) => {
                eprintln!("sync (background): could not list peers: {error}");
                let mut status = self.lock_status();
                status.running = false;
                status.received = 0;
                status.sent = 0;
                status.peers.clear();
                status.error = Some(error.to_string());
                drop(status);
                persist_status(&self.state_path, &self.status);
                self.log_current(SyncTrigger::Background);
                return HeadlessOutcome::Failed;
            }
        };

        {
            let mut status = self.lock_status();
            if status.running {
                return HeadlessOutcome::Busy;
            }
            status.running = true;
            status.received = 0;
            status.sent = 0;
            status.error = None;
            status.peers = peers.iter().cloned().map(PeerSyncStatus::idle).collect();
            for peer in &mut status.peers {
                peer.state = PeerSyncState::Syncing;
            }
        }

        if peers.is_empty() {
            {
                let mut status = self.lock_status();
                status.running = false;
                status.last_synced_at = Some(now_millis());
            }
            self.log_current(SyncTrigger::Background);
            persist_status(&self.state_path, &self.status);
            return HeadlessOutcome::NoPeers;
        }

        let outcomes = self.runtime.block_on(async {
            let mut repo = Repo::open(&self.database)?;
            let topics = repo.topics()?;
            let mut outcomes = Vec::with_capacity(peers.len());
            for addr in &peers {
                let outcome = match decode_addr(addr) {
                    Ok(addr) => {
                        match tokio::time::timeout(
                            Duration::from_secs(30),
                            sync_once(&self.endpoint, addr, &mut repo, &topics),
                        )
                        .await
                        {
                            Ok(result) => result.map_err(|error| error.to_string()),
                            Err(_) => Err("timed out after 30s".to_string()),
                        }
                    }
                    Err(error) => Err(error.to_string()),
                };
                if let Err(error) = &outcome {
                    eprintln!("sync (background): {addr} failed: {error}");
                }
                outcomes.push((addr.clone(), outcome));
            }
            Ok::<_, CoreError>(outcomes)
        });

        let now = now_millis();
        let outcome = match outcomes {
            Ok(outcomes) => {
                let mut status = self.lock_status();
                status.running = false;
                apply_outcomes(&mut status, &peers, &outcomes, now);
                let failed = outcomes
                    .iter()
                    .filter(|(_, result)| result.is_err())
                    .count();
                drop(status);
                self.log_current(SyncTrigger::Background);
                persist_status(&self.state_path, &self.status);
                if failed == peers.len() {
                    HeadlessOutcome::Failed
                } else {
                    HeadlessOutcome::Synced
                }
            }
            Err(error) => {
                eprintln!("sync (background): round failed: {error}");
                let mut status = self.lock_status();
                status.running = false;
                status.error = Some(error.to_string());
                // A round that could not open the log never touched a peer, so
                // clear the spinner the UI would otherwise keep.
                for peer in &mut status.peers {
                    if peer.state == PeerSyncState::Syncing {
                        peer.state = PeerSyncState::Idle;
                    }
                }
                drop(status);
                self.log_current(SyncTrigger::Background);
                persist_status(&self.state_path, &self.status);
                HeadlessOutcome::Failed
            }
        };
        outcome
    }
}

/// Run one headless round, for a process with no Tauri app or UI.
///
/// If the app process is alive, borrow its endpoint and status instead of
/// binding a second endpoint with the same identity. Otherwise bind from the
/// device key, dial every stored peer, persist the result, and close the
/// endpoint again.
pub fn run_headless(database: PathBuf, state_path: PathBuf) -> HeadlessOutcome {
    // The app installs this in `run()`, which a WorkManager-started process
    // never reaches; reqwest (through iroh) needs one before it builds a client.
    let _ = rustls::crypto::ring::default_provider().install_default();

    if let Some(service) = current_service() {
        return service.sync_blocking();
    }

    let Some(_round) = RoundGuard::acquire() else {
        return HeadlessOutcome::Busy;
    };

    match headless_round(&database, &state_path) {
        Ok(outcome) => outcome,
        Err(error) => {
            eprintln!("sync (background): {error}");
            let mut status = SyncStatus::load(&state_path);
            status.running = false;
            status.error = Some(error.to_string());
            if let Err(save_error) = status.save(&state_path) {
                eprintln!("sync (background): could not save state: {save_error}");
            }
            append_log(
                &log_path(&database),
                &SyncLogEntry {
                    at: now_millis(),
                    trigger: SyncTrigger::Background,
                    received: 0,
                    sent: 0,
                    peers: Vec::new(),
                    error: Some(error.to_string()),
                },
            );
            HeadlessOutcome::Failed
        }
    }
}

/// The no-live-service half of [`run_headless`], kept separate so the guard is
/// released even when binding or a round fails.
fn headless_round(database: &Path, state_path: &Path) -> Result<HeadlessOutcome, CoreError> {
    let mut repo = Repo::open(database)?;
    let peers = repo.peers()?;
    let log_file = log_path(database);

    if peers.is_empty() {
        let at = now_millis();
        let mut status = SyncStatus::load(state_path);
        status.running = false;
        status.last_synced_at = Some(at);
        status.error = None;
        status
            .save(state_path)
            .map_err(|error| CoreError::io(state_path.display().to_string(), error))?;
        append_log(
            &log_file,
            &log_from_status(SyncTrigger::Background, &status, at),
        );
        return Ok(HeadlessOutcome::NoPeers);
    }

    let topics = repo.topics()?;
    let secret = repo.device_key()?.secret_bytes();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|error| CoreError::data(format!("could not start sync runtime: {error}")))?;

    let outcomes = runtime.block_on(async {
        let endpoint = bind(secret, Relays::Enabled).await?;
        let mut outcomes = Vec::with_capacity(peers.len());
        for addr in &peers {
            let outcome = match decode_addr(addr) {
                Ok(addr) => {
                    match tokio::time::timeout(
                        Duration::from_secs(30),
                        sync_once(&endpoint, addr, &mut repo, &topics),
                    )
                    .await
                    {
                        Ok(result) => result.map_err(|error| error.to_string()),
                        Err(_) => Err("timed out after 30s".to_string()),
                    }
                }
                Err(error) => Err(error.to_string()),
            };
            if let Err(error) = &outcome {
                eprintln!("sync (background): {addr} failed: {error}");
            }
            outcomes.push((addr.clone(), outcome));
        }
        endpoint.close().await;
        Ok::<_, CoreError>(outcomes)
    })?;

    let now = now_millis();
    let mut status = SyncStatus::load(state_path);
    status.running = false;
    apply_outcomes(&mut status, &peers, &outcomes, now);
    status
        .save(state_path)
        .map_err(|error| CoreError::io(state_path.display().to_string(), error))?;
    append_log(
        &log_file,
        &log_from_status(SyncTrigger::Background, &status, now),
    );

    let failed = outcomes
        .iter()
        .filter(|(_, result)| result.is_err())
        .count();
    if failed == peers.len() {
        Ok(HeadlessOutcome::Failed)
    } else {
        Ok(HeadlessOutcome::Synced)
    }
}

/* --------------------------------------------------------------------- JNI */

/// Called from `app.littlelog.sync.SyncBridge`, which a WorkManager worker
/// reaches in a plain app process with no activity, no WebView and no Tauri
/// `AppState`.
#[cfg(target_os = "android")]
mod android {
    use std::path::PathBuf;

    use jni::objects::{JObject, JString};
    use jni::sys::jint;
    use jni::JNIEnv;

    use crate::widget::WidgetPaths;

    use super::{run_headless, state_path, HeadlessOutcome};

    fn string_arg(env: &mut JNIEnv, value: &JString) -> Option<String> {
        env.get_string(value).ok().map(|text| text.into())
    }

    /// Run one full anti-entropy round. Returns 1 when the round ran (including
    /// when there was nothing to do), and -1 when it should be retried.
    #[no_mangle]
    pub extern "system" fn Java_app_littlelog_sync_SyncBridge_nativeSync(
        mut env: JNIEnv,
        _this: JObject,
        data_dir: JString,
    ) -> jint {
        let Some(dir) = string_arg(&mut env, &data_dir) else {
            return -1;
        };
        let paths = WidgetPaths::discover(PathBuf::from(dir));
        let database = paths.database();
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_headless(database.clone(), state_path(&database))
        }));
        match outcome {
            Ok(HeadlessOutcome::Synced | HeadlessOutcome::NoPeers | HeadlessOutcome::Busy) => 1,
            Ok(HeadlessOutcome::Failed) => -1,
            Err(_) => {
                eprintln!("sync (background): panicked");
                -1
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "little-log-sync-{name}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_last_round_survives_a_restart_without_a_spinner() {
        let root = temp_dir("status");
        let path = root.join(STATE_FILE);
        let mut status = SyncStatus {
            running: true,
            last_synced_at: Some(42),
            received: 3,
            sent: 4,
            ..SyncStatus::default()
        };
        status.peers.push(PeerSyncStatus {
            addr: "ticket".into(),
            peer_id: Some("peer".into()),
            state: PeerSyncState::Ok,
            last_synced_at: Some(41),
            received: 1,
            sent: 2,
            error: None,
        });
        status.peers.push(PeerSyncStatus {
            addr: "other".into(),
            peer_id: None,
            state: PeerSyncState::Syncing,
            last_synced_at: None,
            received: 0,
            sent: 0,
            error: None,
        });
        // Write the file directly, as a process killed mid-round would have.
        std::fs::write(&path, serde_json::to_string_pretty(&status).unwrap()).unwrap();

        let loaded = SyncStatus::load(&path);

        assert!(!loaded.running, "a dead round is not still running");
        assert_eq!(loaded.last_synced_at, Some(42));
        assert_eq!(loaded.received, 3);
        assert_eq!(loaded.sent, 4);
        assert_eq!(loaded.peers.len(), 2);
        assert_eq!(loaded.peers[0].state, PeerSyncState::Ok);
        assert_eq!(
            loaded.peers[1].state,
            PeerSyncState::Idle,
            "a peer that was syncing when the process died must not spin"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_second_round_cannot_take_the_guard() {
        // Wait for any round another test happens to be running.
        let Some(guard) = RoundGuard::acquire_waiting(Duration::from_secs(5)) else {
            panic!("the guard was never released");
        };
        assert!(
            RoundGuard::acquire().is_none(),
            "a foreground and a scheduled round must not overlap"
        );
        drop(guard);
        assert!(
            RoundGuard::acquire_waiting(Duration::from_secs(5)).is_some(),
            "dropping the guard lets the next round start"
        );
    }

    #[test]
    fn a_round_that_reaches_no_peer_keeps_the_previous_timestamp() {
        let peers = vec!["ticket-a".to_string(), "ticket-b".to_string()];
        let outcomes = vec![
            ("ticket-a".to_string(), Err("offline".to_string())),
            ("ticket-b".to_string(), Err("offline".to_string())),
        ];
        let mut status = SyncStatus {
            last_synced_at: Some(7),
            ..SyncStatus::default()
        };

        apply_outcomes(&mut status, &peers, &outcomes, 100);

        assert_eq!(
            status.last_synced_at,
            Some(7),
            "a round nobody answered is not a successful sync"
        );
        assert_eq!(status.peers.len(), 2);
        assert!(status
            .peers
            .iter()
            .all(|peer| peer.state == PeerSyncState::Error));
        assert_eq!(
            status.error.as_deref(),
            Some("2 peers could not be reached.")
        );
    }

    #[test]
    fn one_reachable_peer_marks_the_round_synced() {
        let peers = vec!["ticket-a".to_string(), "ticket-b".to_string()];
        let outcomes = vec![
            (
                "ticket-a".to_string(),
                Ok(SyncReport {
                    received: 3,
                    sent: 4,
                }),
            ),
            ("ticket-b".to_string(), Err("offline".to_string())),
        ];
        let mut status = SyncStatus::default();

        apply_outcomes(&mut status, &peers, &outcomes, 100);

        assert_eq!(status.last_synced_at, Some(100));
        assert_eq!(status.received, 3);
        assert_eq!(status.sent, 4);
        assert_eq!(status.peers[0].state, PeerSyncState::Ok);
        assert_eq!(status.peers[1].state, PeerSyncState::Error);
        assert_eq!(
            status.error.as_deref(),
            Some("One peer could not be reached.")
        );
    }

    fn log_entry(at: i64) -> SyncLogEntry {
        SyncLogEntry {
            at,
            trigger: SyncTrigger::Background,
            received: 1,
            sent: 0,
            peers: vec![SyncLogPeer {
                peer_id: Some("peer".into()),
                received: 1,
                sent: 0,
                error: None,
            }],
            error: None,
        }
    }

    #[test]
    fn the_log_keeps_only_the_newest_rounds() {
        let root = temp_dir("log-trim");
        let database = root.join("little-log.sqlite3");
        let path = log_path(&database);

        for at in 0..55 {
            append_log(&path, &log_entry(at));
        }

        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), LOG_LIMIT);
        assert_eq!(log.first().unwrap().at, 54, "newest first");
        assert_eq!(log.last().unwrap().at, 5, "the oldest entries are dropped");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_log_is_empty_and_corrupt_lines_are_skipped() {
        let root = temp_dir("log-corrupt");
        let database = root.join("little-log.sqlite3");

        assert!(read_log(&database).unwrap().is_empty());

        let path = log_path(&database);
        let good = serde_json::to_string(&log_entry(1)).unwrap();
        std::fs::write(&path, format!("not json\n{good}\n\n")).unwrap();

        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].at, 1);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_headless_round_with_no_peers_records_when_it_ran() {
        let root = temp_dir("headless");
        let database = root.join("little-log.sqlite3");
        {
            let _ = Repo::open(&database).unwrap();
        }
        let state = root.join(STATE_FILE);

        assert_eq!(
            run_headless(database, state.clone()),
            HeadlessOutcome::NoPeers
        );

        let loaded = SyncStatus::load(&state);
        assert!(loaded.last_synced_at.is_some());
        assert!(!loaded.running);
        assert!(loaded.peers.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }
}
