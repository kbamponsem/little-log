//! One round with every known peer.
//!
//! Peers are dialed concurrently and each one has its own timeout, so an
//! unreachable phone costs one timeout rather than blocking everyone behind it.
//! The status is updated as results arrive, which is what lets Settings show
//! "1/2 peers" instead of one spinner.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use little_log_core::validate::now_millis;
use little_log_core::Repo;
use little_log_sync::{decode_addr, sync_once, Endpoint, SyncReport};
use tokio::task::JoinSet;

use super::journal;
use super::state::{apply_outcomes, persist, PeerSyncState, SyncStatus};
use super::{log_from_status, state_path, RoundOutcome, SyncTrigger, PEER_TIMEOUT};

/// Run one round and leave the result in `status` and the log.
///
/// `force_log` records a round that moved nothing. It is set for a manual "Sync
/// now", where "already up to date" is a useful answer, and left off for the
/// automatic triggers so an idle app does not fill the log.
pub(crate) async fn run_round(
    endpoint: &Endpoint,
    database: &Path,
    status: &Arc<Mutex<SyncStatus>>,
    trigger: SyncTrigger,
    force_log: bool,
) -> RoundOutcome {
    let peers = match Repo::open(database).and_then(|repo| repo.peers()) {
        Ok(peers) => peers,
        Err(error) => {
            eprintln!("sync: could not list peers: {error}");
            let now = now_millis();
            {
                let mut status = lock(status);
                status.running = false;
                status.error = Some(error.to_string());
            }
            persist(&state_path(database), status);
            journal::append(
                database,
                &log_from_status(trigger, &lock(status).clone(), now),
            );
            return RoundOutcome {
                failed: 1,
                ..RoundOutcome::default()
            };
        }
    };

    {
        let mut status = lock(status);
        status.mark_running(&peers);
    }

    if peers.is_empty() {
        {
            let mut status = lock(status);
            status.running = false;
            status.error = None;
        }
        persist(&state_path(database), status);
        if force_log {
            journal::append(
                database,
                &log_from_status(trigger, &lock(status).clone(), now_millis()),
            );
        }
        return RoundOutcome::default();
    }

    let mut tasks = JoinSet::new();
    for addr in &peers {
        let endpoint = endpoint.clone();
        let database = database.to_path_buf();
        let status = Arc::clone(status);
        let addr = addr.clone();
        tasks.spawn(async move {
            let result = dial_one(&endpoint, &database, &addr).await;
            // Publish the outcome as soon as it lands; the round itself is not
            // finished until every peer has one.
            let now = now_millis();
            if let Some(peer) = lock(&status)
                .peers
                .iter_mut()
                .find(|peer| peer.addr == addr)
            {
                peer.last_attempt_at = Some(now);
                match &result {
                    Ok(report) => {
                        peer.state = PeerSyncState::Ok;
                        peer.last_synced_at = Some(now);
                        peer.received = report.received;
                        peer.sent = report.sent;
                        peer.error = None;
                    }
                    Err(error) => {
                        peer.state = PeerSyncState::Error;
                        peer.error = Some(error.clone());
                    }
                }
            }
            (addr, result)
        });
    }

    let mut outcomes = Vec::with_capacity(peers.len());
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(outcome) => outcomes.push(outcome),
            // A panic in a peer task is a failure, not a reason to lose the
            // results of the peers that did answer.
            Err(error) => eprintln!("sync: a peer task stopped: {error}"),
        }
    }

    let now = now_millis();
    let (snapshot, outcome) = {
        let mut status = lock(status);
        apply_outcomes(&mut status, &peers, &outcomes, now);
        let outcome = RoundOutcome {
            peers: peers.len(),
            succeeded: status
                .peers
                .iter()
                .filter(|peer| peer.state == PeerSyncState::Ok)
                .count(),
            failed: status
                .peers
                .iter()
                .filter(|peer| peer.state == PeerSyncState::Error)
                .count(),
            received: status.received,
            sent: status.sent,
            rejected: status.rejected,
        };
        (status.clone(), outcome)
    };
    persist(&state_path(database), status);

    let meaningful = outcome.received > 0
        || outcome.sent > 0
        || outcome.rejected > 0
        || snapshot.error.is_some();
    if force_log || meaningful {
        journal::append(database, &log_from_status(trigger, &snapshot, now));
    }

    outcome
}

/// Dial one peer, bounded by [`PEER_TIMEOUT`].
async fn dial_one(endpoint: &Endpoint, database: &Path, addr: &str) -> Result<SyncReport, String> {
    let addr = decode_addr(addr).map_err(|error| error.to_string())?;
    let mut repo = Repo::open(database).map_err(|error| error.to_string())?;
    let topics = repo.topics().map_err(|error| error.to_string())?;
    let deadline = tokio::time::Instant::now() + PEER_TIMEOUT;
    let mut total = SyncReport::default();

    // A long history arrives in bounded messages. Another connection continues
    // from the newly advanced heads; the loop is what makes one trigger enough.
    loop {
        let remaining = deadline
            .checked_duration_since(tokio::time::Instant::now())
            .unwrap_or_default();
        if remaining < Duration::from_millis(200) {
            return partial(total)
                .ok_or_else(|| format!("timed out after {}s", PEER_TIMEOUT.as_secs()));
        }
        let report = match tokio::time::timeout(
            remaining,
            sync_once(endpoint, addr.clone(), &mut repo, &topics),
        )
        .await
        {
            Ok(Ok(report)) => report,
            Ok(Err(error)) => {
                // A connection that dropped after a chunk still moved data; the
                // next trigger continues from the advanced heads instead of the
                // peer being reported unreachable.
                return partial(total).ok_or_else(|| error.to_string());
            }
            Err(_) => {
                return partial(total)
                    .ok_or_else(|| format!("timed out after {}s", PEER_TIMEOUT.as_secs()));
            }
        };
        total.received += report.received;
        total.sent += report.sent;
        total.rejected += report.rejected;
        if !report.truncated {
            return Ok(total);
        }
    }
}

/// A round that moved something before failing is partial success, not a
/// failure the user needs to see as a red row.
fn partial(total: SyncReport) -> Option<SyncReport> {
    (total.received > 0 || total.sent > 0).then_some(total)
}

fn lock(status: &Arc<Mutex<SyncStatus>>) -> std::sync::MutexGuard<'_, SyncStatus> {
    status
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::state::PeerSyncStatus;
    use crate::sync::test_support::{unique_dir, Phone};
    use little_log_sync::{bind, Relays};
    use std::sync::Mutex;

    fn peer<'a>(status: &'a SyncStatus, ticket: &str) -> &'a PeerSyncStatus {
        status
            .peers
            .iter()
            .find(|peer| peer.addr == ticket)
            .expect("the peer is in the status")
    }

    fn temp_database(name: &str) -> std::path::PathBuf {
        unique_dir(&format!("round-{name}")).join("little-log.sqlite3")
    }

    #[tokio::test]
    async fn a_round_with_no_peers_does_not_claim_to_have_synced() {
        let database = temp_database("no-peers");
        let _ = Repo::open(&database).unwrap();
        let endpoint = bind([7u8; 32], Relays::Disabled).await.unwrap();
        let status = Arc::new(Mutex::new(SyncStatus::default()));

        let outcome = run_round(&endpoint, &database, &status, SyncTrigger::Foreground, true).await;

        assert_eq!(outcome.peers, 0);
        assert_eq!(outcome.succeeded, 0);
        assert!(!lock(&status).running);
        assert!(lock(&status).last_synced_at.is_none());
        assert_eq!(journal::read_log(&database).unwrap().len(), 1);

        endpoint.close().await;
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_long_history_converges_in_one_trigger() {
        let mut a = Phone::new("long-a").await;
        let mut b = Phone::new("long-b").await;
        let topic = a.create_baby("Ada");
        let group = a.group_key(&topic);
        b.join(&topic, &group);
        for index in 0..300 {
            a.feed(&topic, &format!("feed {index}"));
        }
        a.remember(&topic, &b.ticket());
        b.serve();

        let status = Arc::new(Mutex::new(SyncStatus::default()));
        let outcome = run_round(
            &a.endpoint,
            &a.database,
            &status,
            SyncTrigger::Foreground,
            false,
        )
        .await;

        assert_eq!(outcome.sent, 301, "the profile and 300 feeds were sent");
        assert_eq!(
            b.event_count(),
            301,
            "the bounded messages continued until the peer was caught up"
        );

        a.close().await;
        b.close().await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_dead_peer_does_not_block_a_live_one() {
        let mut a = Phone::new("a").await;
        let mut b = Phone::new("b").await;
        let c = Phone::new("c").await;
        let topic = a.create_baby("Ada");
        let group = a.group_key(&topic);
        b.join(&topic, &group);
        c.join(&topic, &group);
        a.feed(&topic, "from A");
        a.remember(&topic, &b.ticket());
        a.remember(&topic, &c.ticket());
        b.serve();
        // C was killed: the endpoint is bound, but nothing accepts.

        let status = Arc::new(Mutex::new(SyncStatus::default()));
        let outcome = run_round(
            &a.endpoint,
            &a.database,
            &status,
            SyncTrigger::Foreground,
            true,
        )
        .await;

        assert_eq!(outcome.peers, 2);
        assert_eq!(outcome.succeeded, 1, "the live peer still completed");
        assert_eq!(outcome.failed, 1, "the dead peer is a per-peer failure");
        assert_eq!(b.event_count(), 2, "B pulled the profile and the feed");
        assert_eq!(
            journal::read_log(&a.database).unwrap().len(),
            1,
            "one round is one log entry, not one per peer"
        );
        let state = lock(&status);
        assert_eq!(peer(&state, &b.ticket()).state, PeerSyncState::Ok);
        assert_eq!(peer(&state, &c.ticket()).state, PeerSyncState::Error);
        assert_eq!(
            state.error.as_deref(),
            Some("One peer could not be reached.")
        );
        drop(state);

        a.close().await;
        b.close().await;
        c.close().await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_returning_peer_clears_its_failure_streak_and_an_idle_round_stays_quiet() {
        let mut a = Phone::new("a").await;
        let mut b = Phone::new("b").await;
        let mut c = Phone::new("c").await;
        let topic = a.create_baby("Ada");
        let group = a.group_key(&topic);
        b.join(&topic, &group);
        c.join(&topic, &group);
        a.feed(&topic, "from A");
        a.remember(&topic, &b.ticket());
        a.remember(&topic, &c.ticket());
        b.serve();

        let status = Arc::new(Mutex::new(SyncStatus::default()));
        run_round(
            &a.endpoint,
            &a.database,
            &status,
            SyncTrigger::Foreground,
            true,
        )
        .await;
        assert_eq!(peer(&lock(&status), &c.ticket()).consecutive_failures, 1);

        // C comes back. The round that catches it up moves two events, so it is
        // allowed to log; what matters is that the streak clears.
        c.serve();
        run_round(
            &a.endpoint,
            &a.database,
            &status,
            SyncTrigger::Foreground,
            false,
        )
        .await;

        let state = lock(&status);
        assert_eq!(peer(&state, &b.ticket()).state, PeerSyncState::Ok);
        assert_eq!(peer(&state, &c.ticket()).state, PeerSyncState::Ok);
        assert_eq!(peer(&state, &c.ticket()).consecutive_failures, 0);
        assert!(state.error.is_none());
        drop(state);
        assert_eq!(c.event_count(), 2, "C caught up when it returned");

        // A third round has nothing left to move. It must not add a row.
        let before = journal::read_log(&a.database).unwrap().len();
        run_round(
            &a.endpoint,
            &a.database,
            &status,
            SyncTrigger::Foreground,
            false,
        )
        .await;
        assert_eq!(
            journal::read_log(&a.database).unwrap().len(),
            before,
            "an idle round is not a log entry"
        );

        a.close().await;
        b.close().await;
        c.close().await;
    }
}
