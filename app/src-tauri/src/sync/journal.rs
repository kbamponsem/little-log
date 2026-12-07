//! The bounded, human-readable history behind Settings → View log.
//!
//! A rendezvous runs every fifteen minutes, so logging every attempt would fill
//! the whole history with the same "peer unreachable" line. Consecutive
//! identical failures therefore collapse into one entry with a repeat count;
//! a success or a different failure ends the run.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{log_path, SyncTrigger};

pub(crate) const LOG_FILE: &str = "sync_log.jsonl";
const LOG_LIMIT: usize = 50;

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
    /// Events the peer offered that this device could not store.
    #[serde(default)]
    pub rejected: usize,
    /// How many identical rounds this entry stands for. One unless a run of
    /// failures was collapsed.
    #[serde(default = "one")]
    pub count: u32,
    #[serde(default)]
    pub peers: Vec<SyncLogPeer>,
    #[serde(default)]
    pub error: Option<String>,
}

fn one() -> u32 {
    1
}

/// Read the stored rounds, newest first. Corrupt lines are skipped.
pub fn read_log(database: &Path) -> Result<Vec<SyncLogEntry>, little_log_core::CoreError> {
    let path = log_path(database);
    let mut entries = load(&path)
        .map_err(|error| little_log_core::CoreError::io(path.display().to_string(), error))?;
    entries.reverse();
    Ok(entries)
}

/// Append one round, collapsing a run of identical failures.
pub(crate) fn append(database: &Path, entry: &SyncLogEntry) {
    if let Err(error) = append_file(&log_path(database), entry) {
        eprintln!("sync log: could not append: {error}");
    }
}

fn append_file(path: &Path, entry: &SyncLogEntry) -> std::io::Result<()> {
    let mut entries = load(path)?;
    if let Some(last) = entries.last_mut() {
        if same_failure(last, entry) {
            last.at = entry.at;
            last.count = last.count.saturating_add(entry.count.max(1));
            last.rejected = last.rejected.saturating_add(entry.rejected);
            // Keep the newest wording: an error can gain detail between rounds.
            last.peers = entry.peers.clone();
            last.error = entry.error.clone();
            return write(path, &entries);
        }
    }

    entries.push(entry.clone());
    if entries.len() > LOG_LIMIT {
        let excess = entries.len() - LOG_LIMIT;
        entries.drain(0..excess);
    }
    write(path, &entries)
}

/// Two failures are the same when they carry no traffic, the same trigger and
/// the same per-peer errors. A success or a changed error is a new entry.
fn same_failure(last: &SyncLogEntry, next: &SyncLogEntry) -> bool {
    last.trigger == next.trigger
        && last.error.is_some()
        && next.error.is_some()
        && last.received == 0
        && next.received == 0
        && last.sent == 0
        && next.sent == 0
        && signature(last) == signature(next)
}

fn signature(entry: &SyncLogEntry) -> Vec<(Option<String>, Option<String>)> {
    let mut pairs: Vec<_> = entry
        .peers
        .iter()
        .map(|peer| (peer.peer_id.clone(), peer.error.clone()))
        .collect();
    pairs.sort();
    pairs
}

fn load(path: &Path) -> std::io::Result<Vec<SyncLogEntry>> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    Ok(text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str(line.trim()).ok())
        .collect())
}

fn write(path: &Path, entries: &[SyncLogEntry]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut text = String::new();
    for entry in entries {
        let line = serde_json::to_string(entry).map_err(std::io::Error::other)?;
        text.push_str(&line);
        text.push('\n');
    }
    std::fs::write(path, text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_database(name: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "little-log-journal-{name}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("little-log.sqlite3")
    }

    fn entry(at: i64, trigger: SyncTrigger, error: Option<&str>) -> SyncLogEntry {
        SyncLogEntry {
            at,
            trigger,
            received: 0,
            sent: 0,
            rejected: 0,
            count: 1,
            peers: vec![SyncLogPeer {
                peer_id: Some("peer".into()),
                received: 0,
                sent: 0,
                error: error.map(str::to_string),
            }],
            error: error.map(str::to_string),
        }
    }

    #[test]
    fn the_log_keeps_only_the_newest_rounds() {
        let database = temp_database("trim");
        for at in 0..(LOG_LIMIT as i64 + 5) {
            append(&database, &entry(at, SyncTrigger::Foreground, None));
        }
        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), LOG_LIMIT);
        assert_eq!(log.first().unwrap().at, LOG_LIMIT as i64 + 4);
        assert_eq!(log.last().unwrap().at, 5);
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    #[test]
    fn identical_failures_collapse_into_one_entry() {
        let database = temp_database("compact");
        for at in 10..14 {
            append(
                &database,
                &entry(at, SyncTrigger::Rendezvous, Some("offline")),
            );
        }
        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), 1, "one outage must not be four rows");
        assert_eq!(log[0].count, 4);
        assert_eq!(log[0].at, 13, "the entry carries the latest attempt");
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    #[test]
    fn a_success_or_a_different_failure_ends_the_run() {
        let database = temp_database("break-run");
        append(
            &database,
            &entry(1, SyncTrigger::Rendezvous, Some("offline")),
        );
        append(
            &database,
            &entry(2, SyncTrigger::Rendezvous, Some("offline")),
        );

        let mut success = entry(3, SyncTrigger::Rendezvous, None);
        success.received = 2;
        append(&database, &success);

        append(
            &database,
            &entry(4, SyncTrigger::Rendezvous, Some("timeout")),
        );

        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), 3);
        assert_eq!(log[0].error.as_deref(), Some("timeout"));
        assert_eq!(log[1].received, 2);
        assert_eq!(log[2].count, 2);
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    #[test]
    fn a_different_trigger_is_a_new_entry() {
        let database = temp_database("trigger");
        append(
            &database,
            &entry(1, SyncTrigger::Foreground, Some("offline")),
        );
        append(
            &database,
            &entry(2, SyncTrigger::Rendezvous, Some("offline")),
        );
        assert_eq!(read_log(&database).unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    #[test]
    fn a_missing_log_is_empty_and_corrupt_lines_are_skipped() {
        let database = temp_database("corrupt");
        assert!(read_log(&database).unwrap().is_empty());

        let path = log_path(&database);
        let good = serde_json::to_string(&entry(1, SyncTrigger::Join, None)).unwrap();
        std::fs::write(&path, format!("not json\n{good}\n\n")).unwrap();

        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].at, 1);
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }

    #[test]
    fn an_old_entry_without_a_count_reads_as_one() {
        let database = temp_database("legacy");
        let path = log_path(&database);
        std::fs::write(
            &path,
            r#"{"at":5,"trigger":"foreground","received":1,"sent":0,"peers":[],"error":null}"#,
        )
        .unwrap();
        let log = read_log(&database).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].count, 1);
        assert_eq!(log[0].rejected, 0);
        let _ = std::fs::remove_dir_all(database.parent().unwrap());
    }
}
