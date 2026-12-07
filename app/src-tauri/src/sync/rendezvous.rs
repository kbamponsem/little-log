//! The background rendezvous window.
//!
//! Android wakes this in a process with no Tauri app and no WebView. The round
//! binds an endpoint, **accepts inbound peers for the whole window**, and dials
//! every known peer with retries. Both sides dial and both sides accept, so two
//! phones that were both dead at the same instant can still meet.
//!
//! A window is one round. It logs a single aggregated entry and only when
//! something moved or failed, so a quiet night does not fill the sync log.

use std::path::{Path, PathBuf};
use std::time::Duration;

use little_log_core::validate::now_millis;
use little_log_core::{CoreError, Repo};
use little_log_sync::{bind, decode_addr, serve, sync_once, Endpoint, Relays, SyncReport};
use tokio::task::JoinSet;
use tokio::time::Instant;

use super::journal;
use super::service::current_service;
use super::state::{apply_outcomes, SyncStatus};
use super::{log_from_status, state_path, RoundGuard, SyncTrigger};

/// What a rendezvous attempt did, in terms the JNI bridge can report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RendezvousOutcome {
    /// At least one peer completed an exchange.
    Synced,
    /// There was nothing to dial.
    NoPeers,
    /// The app's foreground manager is already running in this process.
    Skipped,
    /// Another round owns the peers right now; not an error.
    Busy,
    /// Every peer that was tried failed, or the window could not start.
    Failed,
}

/// The longest single dial attempt inside a window.
const ATTEMPT_TIMEOUT: Duration = Duration::from_secs(12);

/// How long the accept loop stays up after this side's dials all succeeded.
///
/// A round has two directions. Our dial finishing only means *our* exchange is
/// done; the peer's dial is often still in flight. Closing the endpoint the
/// moment our side succeeds cuts that connection before its final `Done`, which
/// makes the peer record a failure even though the data arrived.
const ACCEPT_GRACE: Duration = Duration::from_secs(10);

/// Run one rendezvous window, from a JNI or test caller.
pub fn run_rendezvous(database: PathBuf, window: Duration) -> RendezvousOutcome {
    // reqwest (through iroh) is built with `rustls-no-provider`; a process
    // started by an alarm never reaches the app's `run()`.
    let _ = rustls::crypto::ring::default_provider().install_default();

    // If the app process is alive it is already listening and syncing; waking a
    // second endpoint with the same identity is pointless.
    if current_service().is_some() {
        return RendezvousOutcome::Skipped;
    }

    let Some(_guard) = RoundGuard::acquire() else {
        return RendezvousOutcome::Busy;
    };

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("sync (rendezvous): could not start runtime: {error}");
            return RendezvousOutcome::Failed;
        }
    };

    let result = runtime.block_on(async {
        let repo = Repo::open(&database)?;
        let peers = repo.peers()?;
        if peers.is_empty() {
            return Ok::<_, CoreError>((peers, Vec::new()));
        }
        let topics = repo.topics()?;
        let secret = repo.device_key()?.secret_bytes();
        drop(repo);

        let endpoint = bind(secret, Relays::Enabled).await?;
        let outcomes = rendezvous_with(&endpoint, &database, &peers, &topics, window).await?;
        endpoint.close().await;
        Ok((peers, outcomes))
    });

    let (peers, outcomes) = match result {
        Ok(value) => value,
        Err(error) => {
            eprintln!("sync (rendezvous): {error}");
            let mut status = SyncStatus::load(&state_path(&database));
            status.running = false;
            status.error = Some(error.to_string());
            let _ = status.save(&state_path(&database));
            journal::append(
                &database,
                &log_from_status(SyncTrigger::Rendezvous, &status, now_millis()),
            );
            return RendezvousOutcome::Failed;
        }
    };

    let now = now_millis();
    let mut status = SyncStatus::load(&state_path(&database));
    apply_outcomes(&mut status, &peers, &outcomes, now);
    let _ = status.save(&state_path(&database));

    let meaningful =
        status.received > 0 || status.sent > 0 || status.rejected > 0 || status.error.is_some();
    if meaningful {
        journal::append(
            &database,
            &log_from_status(SyncTrigger::Rendezvous, &status, now),
        );
    }

    if peers.is_empty() {
        RendezvousOutcome::NoPeers
    } else if outcomes.iter().any(|(_, result)| result.is_ok()) {
        RendezvousOutcome::Synced
    } else {
        RendezvousOutcome::Failed
    }
}

/// The transport half of a window: accept for the duration, dial with retries.
///
/// Split from [`run_rendezvous`] so a test can run two of these against each
/// other with their own endpoints, and so the guard and state are applied only
/// once the socket work is done.
async fn rendezvous_with(
    endpoint: &Endpoint,
    database: &Path,
    peers: &[String],
    topics: &[String],
    window: Duration,
) -> Result<Vec<(String, Result<SyncReport, String>)>, CoreError> {
    // This is the fix for the old headless path: without a Router, an inbound
    // connection is refused, so two headless phones could never meet.
    let router = serve(endpoint.clone(), database.to_path_buf());
    let deadline = Instant::now() + window;

    let mut tasks = JoinSet::new();
    for addr in peers {
        let endpoint = endpoint.clone();
        let database = database.to_path_buf();
        let topics = topics.to_vec();
        let addr = addr.clone();
        tasks.spawn(async move {
            let outcome = dial_until(&endpoint, &database, &topics, &addr, deadline).await;
            (addr, outcome)
        });
    }

    let mut outcomes = Vec::with_capacity(peers.len());
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(outcome) => outcomes.push(outcome),
            Err(error) => eprintln!("sync (rendezvous): a peer task stopped: {error}"),
        }
    }

    // Keep accepting after the dials. If one failed, wait for the whole
    // window: the other side may still dial us. If they all succeeded, a short
    // grace is enough for the peer's own dial to finish its final `Done`.
    let all_ok = outcomes.len() == peers.len() && outcomes.iter().all(|(_, result)| result.is_ok());
    let now = Instant::now();
    let until = if all_ok {
        (now + ACCEPT_GRACE).min(deadline)
    } else {
        deadline
    };
    if until > now {
        tokio::time::sleep_until(until).await;
    }

    drop(router);
    Ok(outcomes)
}

/// Dial one peer, retrying with backoff until the window ends.
async fn dial_until(
    endpoint: &Endpoint,
    database: &Path,
    topics: &[String],
    addr: &str,
    deadline: Instant,
) -> Result<SyncReport, String> {
    let addr = decode_addr(addr).map_err(|error| error.to_string())?;
    let mut repo = Repo::open(database).map_err(|error| error.to_string())?;
    let delays = [0u64, 2, 4, 8, 15];
    let mut last = "the rendezvous window ended".to_string();
    let mut total = SyncReport::default();

    'attempts: for (attempt, delay) in delays.iter().enumerate() {
        if attempt > 0 {
            let wake = (Instant::now() + Duration::from_secs(*delay)).min(deadline);
            if wake > Instant::now() {
                tokio::time::sleep_until(wake).await;
            }
        }
        // A long history is delivered in bounded messages. Stay on this peer
        // and request the next slice; only a failed attempt goes back to the
        // backoff schedule.
        loop {
            let now = Instant::now();
            if now >= deadline {
                break 'attempts;
            }
            let budget = deadline
                .checked_duration_since(now)
                .unwrap_or_default()
                .min(ATTEMPT_TIMEOUT);
            if budget < Duration::from_millis(500) {
                break 'attempts;
            }
            match tokio::time::timeout(budget, sync_once(endpoint, addr.clone(), &mut repo, topics))
                .await
            {
                Ok(Ok(report)) => {
                    total.received += report.received;
                    total.sent += report.sent;
                    total.rejected += report.rejected;
                    if !report.truncated {
                        return Ok(total);
                    }
                }
                Ok(Err(error)) => {
                    last = error.to_string();
                    break;
                }
                Err(_) => {
                    last = format!("timed out after {}s", budget.as_secs());
                    break;
                }
            }
        }
    }

    // A window that ran out after moving some events is partial progress, not
    // a failed peer; the next window starts from the advanced heads.
    if total.received > 0 || total.sent > 0 {
        Ok(total)
    } else {
        Err(last)
    }
}

/* --------------------------------------------------------------------- JNI */

/// Called from `app.littlelog.sync.SyncBridge`, which the rendezvous service
/// reaches in a plain app process with no activity, no WebView and no Tauri
/// `AppState`.
#[cfg(target_os = "android")]
mod android {
    use std::path::PathBuf;
    use std::time::Duration;

    use jni::objects::{JObject, JString};
    use jni::sys::{jboolean, jint, JNI_FALSE, JNI_TRUE};
    use jni::JNIEnv;

    use crate::widget::WidgetPaths;

    use super::{run_rendezvous, RendezvousOutcome};
    use crate::sync::current_service;

    /// Run one rendezvous window. Returns 1 when the window completed (including
    /// when it was skipped or had nothing to dial), and -1 when it should be
    /// treated as a failed attempt.
    #[no_mangle]
    pub extern "system" fn Java_app_littlelog_sync_SyncBridge_nativeRendezvous(
        mut env: JNIEnv,
        _this: JObject,
        data_dir: JString,
        window_seconds: jint,
    ) -> jint {
        let Some(dir) = env
            .get_string(&data_dir)
            .ok()
            .map(|text| text.to_string_lossy().into_owned())
        else {
            return -1;
        };
        let paths = WidgetPaths::discover(PathBuf::from(dir));
        let window = Duration::from_secs(window_seconds.clamp(10, 90) as u64);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_rendezvous(paths.database(), window)
        }));
        match outcome {
            Ok(
                RendezvousOutcome::Synced
                | RendezvousOutcome::NoPeers
                | RendezvousOutcome::Skipped
                | RendezvousOutcome::Busy,
            ) => 1,
            Ok(RendezvousOutcome::Failed) => -1,
            Err(_) => {
                eprintln!("sync (rendezvous): panicked");
                -1
            }
        }
    }

    /// Whether the app's foreground manager is alive in this process.
    ///
    /// The alarm receiver asks before starting the foreground service, so an
    /// open app does not flash a notification for a round it will skip.
    #[no_mangle]
    pub extern "system" fn Java_app_littlelog_sync_SyncBridge_nativeServiceActive(
        _env: JNIEnv,
        _this: JObject,
    ) -> jboolean {
        if current_service().is_some() {
            JNI_TRUE
        } else {
            JNI_FALSE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::round::run_round;
    use crate::sync::test_support::{unique_dir, Phone};
    use little_log_core::model::{Entry, EntryKind};
    use little_log_sync::{bind, encode_addr, Relays};

    fn temp_database(name: &str) -> PathBuf {
        unique_dir(&format!("rendezvous-{name}")).join("little-log.sqlite3")
    }

    /// Two devices, both headless, both dial and both accept. This is the case
    /// the old WorkManager path could not do.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn two_headless_devices_converge_at_one_slot() {
        let database_a = temp_database("a");
        let database_b = temp_database("b");

        let repo_a = Repo::open(&database_a).unwrap();
        let key_a = repo_a.device_key().unwrap();
        let mut clock_a = repo_a.clock(key_a.id()).unwrap();
        let baby = repo_a
            .create_baby(&key_a, &mut clock_a, "Ada", "2026-02-14")
            .unwrap();
        let topic = baby.id.clone().expect("a created baby has an id");
        let group = repo_a.group_key(&topic).unwrap().unwrap();
        let mut entry = Entry::new(EntryKind::Feed, 1_760_000_000_000);
        entry.baby_id = Some(topic.clone());
        entry.note = Some("from A".into());
        repo_a
            .record_new_entry(&key_a, &mut clock_a, &entry)
            .unwrap();

        // B knows the child and its key, as a device that redeemed an invite
        // does, but has none of the history.
        let repo_b = Repo::open(&database_b).unwrap();
        repo_b.save_group_key(&topic, &group).unwrap();

        let key_b = repo_b.device_key().unwrap();
        let endpoint_a = bind(key_a.secret_bytes(), Relays::Disabled).await.unwrap();
        let endpoint_b = bind(key_b.secret_bytes(), Relays::Disabled).await.unwrap();
        let ticket_a = encode_addr(&endpoint_a.addr());
        let ticket_b = encode_addr(&endpoint_b.addr());
        repo_a.save_peer(&topic, &ticket_b).unwrap();
        repo_b.save_peer(&topic, &ticket_a).unwrap();

        let peers_a = vec![ticket_b.clone()];
        let peers_b = vec![ticket_a.clone()];
        let topics = vec![topic.clone()];

        let (outcome_a, outcome_b) = tokio::join!(
            rendezvous_with(
                &endpoint_a,
                &database_a,
                &peers_a,
                &topics,
                Duration::from_secs(6)
            ),
            rendezvous_with(
                &endpoint_b,
                &database_b,
                &peers_b,
                &topics,
                Duration::from_secs(6)
            ),
        );
        assert!(
            outcome_a.unwrap().iter().any(|(_, result)| result.is_ok()),
            "A should reach B"
        );
        assert!(
            outcome_b.unwrap().iter().any(|(_, result)| result.is_ok()),
            "B should reach A"
        );

        let repo_a = Repo::open(&database_a).unwrap();
        let repo_b = Repo::open(&database_b).unwrap();
        assert_eq!(repo_a.log().count().unwrap(), 2, "the profile and the feed");
        assert_eq!(
            repo_b.log().count().unwrap(),
            repo_a.log().count().unwrap(),
            "both logs hold the same set"
        );
        let _ = std::fs::remove_dir_all(database_a.parent().unwrap());
        let _ = std::fs::remove_dir_all(database_b.parent().unwrap());
    }

    #[test]
    fn a_window_with_no_peers_is_not_a_failure() {
        let database = temp_database("empty");
        let _ = Repo::open(&database).unwrap();
        assert_eq!(
            run_rendezvous(database.clone(), Duration::from_secs(1)),
            RendezvousOutcome::NoPeers
        );
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    /// The whole two-layer story on simulated devices: one foreground round
    /// while both apps are open, then both apps close, one logs, and a fresh
    /// rendezvous window catches the other up.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn the_foreground_manager_and_a_later_rendezvous_both_converge() {
        let mut a = Phone::new("layers-a").await;
        let mut b = Phone::new("layers-b").await;
        let topic = a.create_baby("Ada");
        let group = a.group_key(&topic);
        b.join(&topic, &group);
        a.feed(&topic, "before the apps close");
        a.remember(&topic, &b.ticket());
        b.remember(&topic, &a.ticket());

        // Both apps are open: both endpoints accept and both dial.
        a.serve();
        b.serve();
        let status_a = std::sync::Arc::new(std::sync::Mutex::new(SyncStatus::default()));
        let status_b = std::sync::Arc::new(std::sync::Mutex::new(SyncStatus::default()));
        let (foreground_a, foreground_b) = tokio::join!(
            run_round(
                &a.endpoint,
                &a.database,
                &status_a,
                SyncTrigger::Foreground,
                false,
            ),
            run_round(
                &b.endpoint,
                &b.database,
                &status_b,
                SyncTrigger::Foreground,
                false,
            ),
        );
        assert_eq!(foreground_a.succeeded, 1, "A reached B");
        assert_eq!(foreground_b.succeeded, 1, "B reached A");
        assert_eq!(a.notes(), b.notes());

        // Android kills both processes. A logs while B is away.
        a.stop_serving();
        b.stop_serving();
        a.feed(&topic, "while B was closed");

        // The alarm wakes both: fresh accept loops over the same endpoints.
        let topics = vec![topic.clone()];
        let peers_a = a.repo.peers().unwrap();
        let peers_b = b.repo.peers().unwrap();
        let (window_a, window_b) = tokio::join!(
            rendezvous_with(
                &a.endpoint,
                &a.database,
                &peers_a,
                &topics,
                Duration::from_secs(6),
            ),
            rendezvous_with(
                &b.endpoint,
                &b.database,
                &peers_b,
                &topics,
                Duration::from_secs(6),
            ),
        );
        assert!(
            window_a.unwrap().iter().any(|(_, result)| result.is_ok()),
            "A reached B in the window"
        );
        assert!(
            window_b.unwrap().iter().any(|(_, result)| result.is_ok()),
            "B reached A in the window"
        );
        assert_eq!(a.notes(), b.notes(), "both replicas hold the same entries");
        assert!(b.notes().iter().any(|note| note == "while B was closed"));

        a.close().await;
        b.close().await;
    }
}
