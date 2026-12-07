//! The foreground sync manager.
//!
//! One endpoint and one accept loop live for the whole app process. Triggers
//! are queued and coalesced: opening the app, logging a feed and tapping "Sync
//! now" while a round is running produce at most one more round, not three.
//! The worker owns the round, so there is exactly one writer at a time.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use little_log_core::timer::active_timers;
use little_log_core::validate::now_millis;
use little_log_core::{CoreError, Repo};
use little_log_sync::{
    bind, decode_addr, dialable_addr, encode_addr, join_once, serve, sync_once, Endpoint,
    JoinReply, Relays, Router, SyncReport,
};
use tokio::runtime::Runtime;
use tokio::sync::{mpsc, oneshot};

use crate::timer_notification;

use super::journal::{self, SyncLogEntry, SyncLogPeer};
use super::round::run_round;
use super::state::SyncStatus;
use super::{state_path, RoundGuard, RoundOutcome, SyncTrigger};

/// The live service, when the app is open. A rendezvous that starts in this
/// process sees it and skips: the foreground manager is already listening.
static LIVE_SERVICE: OnceLock<Mutex<Weak<SyncService>>> = OnceLock::new();

fn live_service() -> &'static Mutex<Weak<SyncService>> {
    LIVE_SERVICE.get_or_init(|| Mutex::new(Weak::new()))
}

/// The running service, if the app process is alive.
pub fn current_service() -> Option<Arc<SyncService>> {
    live_service()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .upgrade()
}

/// Register the running service so the rendezvous path can see it.
pub fn register(service: &Arc<SyncService>) {
    let mut slot = live_service()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Arc::downgrade(service);
}

/// One request to run a round. `reply` is set only for a manual "Sync now".
struct Request {
    trigger: SyncTrigger,
    /// Log even when the round moved nothing, for an explicit user action.
    force_log: bool,
    reply: Option<oneshot::Sender<RoundOutcome>>,
}

/// The requests already waiting when the worker is free.
#[derive(Default)]
struct Batch {
    trigger: Option<SyncTrigger>,
    force_log: bool,
    replies: Vec<oneshot::Sender<RoundOutcome>>,
}

impl Batch {
    fn push(&mut self, request: Request) {
        self.trigger = Some(match self.trigger {
            Some(trigger) => trigger.merge(request.trigger),
            None => request.trigger,
        });
        self.force_log |= request.force_log;
        if let Some(reply) = request.reply {
            self.replies.push(reply);
        }
    }
}

/// Take the next request and everything already queued behind it.
///
/// This is the coalescing rule: opening the app, logging a feed and tapping
/// "Sync now" in quick succession is one round, not three. Requests that arrive
/// while the round runs wait for the next batch, so a trigger is never dropped.
async fn next_batch(queue: &mut mpsc::UnboundedReceiver<Request>) -> Option<Batch> {
    let first = queue.recv().await?;
    let mut batch = Batch::default();
    batch.push(first);
    while let Ok(next) = queue.try_recv() {
        batch.push(next);
    }
    Some(batch)
}

/// The app's peer sync, or the reason it is not running.
pub struct SyncService {
    runtime: Runtime,
    endpoint: Endpoint,
    database: PathBuf,
    app: tauri::AppHandle,
    /// Shared with the worker; read by Settings.
    status: Arc<Mutex<SyncStatus>>,
    requests: mpsc::UnboundedSender<Request>,
    /// Held so the accept loop lives as long as the service does.
    _router: Router,
}

impl SyncService {
    /// Bind this device's endpoint and start the manager.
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

        // Both inside the runtime: `serve` starts the accept loop with
        // `tokio::task::spawn`, and Tauri's setup thread has no runtime in
        // context, so spawning there aborts the process.
        let (endpoint, router) = runtime.block_on(async {
            let endpoint = bind(secret, Relays::Enabled).await?;
            let router = serve(endpoint.clone(), database.clone());
            Ok::<_, CoreError>((endpoint, router))
        })?;

        let state_path = state_path(&database);
        let status = Arc::new(Mutex::new(SyncStatus::load(&state_path)));
        let (requests, mut queue) = mpsc::unbounded_channel::<Request>();

        let worker_endpoint = endpoint.clone();
        let worker_database = database.clone();
        let worker_status = Arc::clone(&status);
        let worker_app = app.clone();
        runtime.spawn(async move {
            while let Some(batch) = next_batch(&mut queue).await {
                let Some(_guard) = RoundGuard::acquire_waiting(Duration::from_secs(30)) else {
                    for reply in batch.replies {
                        let _ = reply.send(RoundOutcome::default());
                    }
                    continue;
                };
                let outcome = run_round(
                    &worker_endpoint,
                    &worker_database,
                    &worker_status,
                    batch.trigger.unwrap_or(SyncTrigger::Foreground),
                    batch.force_log,
                )
                .await;
                if outcome.received > 0 {
                    refresh_timers(&worker_app, &worker_database);
                }
                for reply in batch.replies {
                    let _ = reply.send(outcome);
                }
            }
        });

        Ok(Self {
            runtime,
            endpoint,
            database,
            app,
            status,
            requests,
            _router: router,
        })
    }

    /// Ask for a round without waiting. Used on app open and after a write.
    pub fn sync_in_background(&self) {
        let _ = self.requests.send(Request {
            trigger: SyncTrigger::Foreground,
            force_log: false,
            reply: None,
        });
    }

    /// Run a round now and wait for its result.
    ///
    /// Bounded so a wedged peer cannot hold the Settings button forever; the
    /// per-peer timeout normally ends the round well before this.
    pub async fn sync_now(&self) -> RoundOutcome {
        let (reply, result) = oneshot::channel();
        if self
            .requests
            .send(Request {
                trigger: SyncTrigger::Foreground,
                force_log: true,
                reply: Some(reply),
            })
            .is_err()
        {
            return RoundOutcome::default();
        }
        match tokio::time::timeout(Duration::from_secs(90), result).await {
            Ok(Ok(outcome)) => outcome,
            _ => RoundOutcome::default(),
        }
    }

    /// This device's address, as an invite carries it.
    ///
    /// Waits for a relay connection first: a ticket minted before the endpoint
    /// is online can lack a relay URL and be unreachable from another network.
    pub fn ticket(&self) -> String {
        let ticket = self
            .runtime
            .block_on(async { encode_addr(&dialable_addr(&self.endpoint).await) });
        ticket
    }

    /// This device's peer id, for diagnostics.
    pub fn peer_id(&self) -> String {
        little_log_sync::peer_id(&self.endpoint)
    }

    /// A round with one peer, waited for. Used when redeeming an invite.
    pub fn sync_with(&self, addr: &str) -> Result<SyncReport, CoreError> {
        let addr = decode_addr(addr)?;
        let peer_id = addr.id.to_string();
        let _round = RoundGuard::acquire_waiting(Duration::from_secs(15))
            .ok_or_else(|| CoreError::invalid("a sync round is still running"))?;
        let database = self.database.clone();
        let endpoint = self.endpoint.clone();
        let report = self.runtime.block_on(async move {
            let mut repo = Repo::open(&database)?;
            let topics = repo.topics()?;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
            let mut total = SyncReport::default();
            loop {
                let remaining = deadline
                    .checked_duration_since(tokio::time::Instant::now())
                    .unwrap_or_default();
                if remaining < Duration::from_millis(200) {
                    return Err(CoreError::data("the join timed out after 60s"));
                }
                let report = match tokio::time::timeout(
                    remaining,
                    sync_once(&endpoint, addr.clone(), &mut repo, &topics),
                )
                .await
                {
                    Ok(result) => result?,
                    Err(_) => return Err(CoreError::data("the join timed out after 60s")),
                };
                total.received += report.received;
                total.sent += report.sent;
                total.rejected += report.rejected;
                if !report.truncated {
                    return Ok(total);
                }
            }
        });

        let at = now_millis();
        let entry = match &report {
            Ok(report) => SyncLogEntry {
                at,
                trigger: SyncTrigger::Join,
                received: report.received,
                sent: report.sent,
                rejected: report.rejected,
                count: 1,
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
                rejected: 0,
                count: 1,
                peers: vec![SyncLogPeer {
                    peer_id: Some(peer_id),
                    received: 0,
                    sent: 0,
                    error: Some(error.to_string()),
                }],
                error: Some(error.to_string()),
            },
        };
        journal::append(&self.database, &entry);
        // The invite acceptance pulls history that can include a running timer.
        if report.is_ok() {
            refresh_timers(&self.app, &self.database);
        }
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
    ) -> Result<JoinReply, CoreError> {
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
        reply
    }

    /// A snapshot for the UI. Peers come from the database as well, so a newly
    /// remembered invite shows up before the first round touches it.
    pub fn snapshot(&self) -> SyncStatus {
        let mut status = self
            .status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Ok(repo) = Repo::open(&self.database) {
            if let Ok(addrs) = repo.peers() {
                status.reconcile(addrs);
            }
        }
        status
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(trigger: SyncTrigger, force_log: bool) -> Request {
        Request {
            trigger,
            force_log,
            reply: None,
        }
    }

    #[tokio::test]
    async fn requests_that_arrive_together_are_one_batch() {
        let (queue, mut receiver) = mpsc::unbounded_channel();
        queue.send(request(SyncTrigger::Background, false)).unwrap();
        queue.send(request(SyncTrigger::Foreground, false)).unwrap();
        let (reply, _) = oneshot::channel();
        queue
            .send(Request {
                trigger: SyncTrigger::Rendezvous,
                force_log: true,
                reply: Some(reply),
            })
            .unwrap();

        let batch = next_batch(&mut receiver).await.unwrap();

        assert_eq!(batch.trigger, Some(SyncTrigger::Foreground));
        assert!(batch.force_log, "a manual request forces a log");
        assert_eq!(
            batch.replies.len(),
            1,
            "the manual caller still gets a reply"
        );
        assert!(receiver.try_recv().is_err(), "the queue is empty");
    }

    #[tokio::test]
    async fn a_request_that_arrives_during_a_round_is_the_next_batch() {
        let (queue, mut receiver) = mpsc::unbounded_channel();
        queue.send(request(SyncTrigger::Foreground, false)).unwrap();
        assert_eq!(
            next_batch(&mut receiver).await.unwrap().trigger,
            Some(SyncTrigger::Foreground)
        );

        // This is the request that the old service dropped when a round was
        // already running.
        queue.send(request(SyncTrigger::Background, false)).unwrap();
        assert_eq!(
            next_batch(&mut receiver).await.unwrap().trigger,
            Some(SyncTrigger::Background)
        );
    }
}

/// Re-derive the Android timer notifications after a round that received
/// events: a timer may have started or stopped on the other device.
fn refresh_timers(app: &tauri::AppHandle, database: &Path) {
    let timers = match Repo::open(database).and_then(|repo| active_timers(&repo)) {
        Ok(timers) => timers,
        Err(error) => {
            eprintln!("timer notification: could not read open entries: {error}");
            return;
        }
    };
    if let Err(error) = timer_notification::sync(app, &timers) {
        eprintln!("timer notification: could not sync after a round: {error}");
    }
}
