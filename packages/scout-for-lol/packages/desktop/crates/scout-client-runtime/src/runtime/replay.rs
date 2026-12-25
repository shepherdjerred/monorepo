//! Replay file scanning, offers, and upload.
//!
//! This file walks the replay directory. `file` reads a file's identity,
//! `offer` asks the server about it, `delivery` settles it, `event` records
//! what happened, and `inventory` reports what the device holds.

use scout_client_core::backend::ScoutBackendClient;
use scout_client_core::credentials::DeviceCredential;
use scout_client_core::diagnostics::Diagnostics;
use scout_client_core::lcu::LcuClient;
use scout_client_core::lcu::LcuEndpoint;
use scout_client_core::lcu::discover_lockfile;
use scout_client_core::outbox::ObservationOutbox;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use std::time::UNIX_EPOCH;
use tokio::task::JoinHandle;

use super::gameflow::optional_lockfile;
use super::state::{StateHub, clear_replay_error, set_replay_error, update_state};

mod delivery;
mod event;
mod file;
mod inventory;
mod offer;
pub(super) use inventory::report_replay_inventory;

use delivery::{ReplayDelivery, deliver_replay};
use file::{replay_game_id, replay_platform_id, replay_sha256};

/// Reads the current time in Unix milliseconds.
///
/// A scan reads it again for each receipt it checks or stores, so the time
/// stored with a server's answer is when the answer arrived, however long the
/// upload before it took.
type ReplayClock<'a> = dyn Fn() -> i64 + Sync + 'a;

fn wall_clock_millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(super) type ReplayUploadTask = JoinHandle<Result<(), String>>;

pub(super) fn start_replay_upload(
    backend: &ScoutBackendClient,
    outbox: &ObservationOutbox,
    credential: &DeviceCredential,
    diagnostics: &Arc<Diagnostics>,
) -> ReplayUploadTask {
    let backend = backend.clone();
    let outbox = outbox.clone();
    let credential = credential.clone();
    let diagnostics = Arc::clone(diagnostics);
    tokio::spawn(
        async move { upload_new_replays(&backend, &outbox, &credential, &diagnostics).await },
    )
}

pub(super) fn cancel_replay_upload(task: &mut Option<ReplayUploadTask>) {
    if let Some(active) = task.take() {
        active.abort();
    }
}

pub(super) async fn finish_replay_upload(state: &StateHub, task: &mut Option<ReplayUploadTask>) {
    if !task.as_ref().is_some_and(JoinHandle::is_finished) {
        return;
    }
    let Some(finished) = task.take() else {
        return;
    };
    match finished.await {
        Ok(Ok(())) => update_state(state, clear_replay_error),
        Ok(Err(error)) => set_replay_error(state, error),
        Err(error) => set_replay_error(state, format!("Replay upload task failed: {error}")),
    }
}

pub(super) async fn upload_new_replays(
    backend: &ScoutBackendClient,
    outbox: &ObservationOutbox,
    credential: &DeviceCredential,
    diagnostics: &Diagnostics,
) -> Result<(), String> {
    // Collected rather than returned on sight: a failure on one file must not
    // skip every replay behind it in the directory.
    let mut scan_error: Option<String> = None;
    let Some(lockfile) = optional_lockfile(discover_lockfile())? else {
        return Ok(());
    };
    let client = LcuClient::new(&lockfile).map_err(|error| error.to_string())?;
    let replay_path = client
        .get(LcuEndpoint::ReplayPath)
        .await
        .map_err(|error| error.to_string())?
        .and_then(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .or_else(|| value.get("path")?.as_str().map(str::to_owned))
        });
    let Some(replay_path) = replay_path else {
        return Ok(());
    };
    for entry in std::fs::read_dir(replay_path).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        match scan_replay_entry(
            backend,
            outbox,
            credential,
            diagnostics,
            &entry,
            &wall_clock_millis,
        )
        .await?
        {
            ReplayDelivery::Settled | ReplayDelivery::Deferred => {}
            ReplayDelivery::Unresolved(detail) => {
                scan_error.get_or_insert(detail);
            }
        }
    }
    match scan_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// Consider one directory entry, and deliver it when it is a settled replay.
///
/// Entries that are not finished replays are reported as `Settled`: there is
/// nothing to deliver and nothing to report.
///
/// A file whose rejection has lapsed (see
/// [`scout_client_core::outbox::REPLAY_REJECTION_RECHECK_MILLIS`]) is neither
/// skipped by its file identity nor by its digest, so it is offered again.
async fn scan_replay_entry(
    backend: &ScoutBackendClient,
    outbox: &ObservationOutbox,
    credential: &DeviceCredential,
    diagnostics: &Diagnostics,
    entry: &std::fs::DirEntry,
    clock: &ReplayClock<'_>,
) -> Result<ReplayDelivery, String> {
    {
        if !entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            return Ok(ReplayDelivery::Settled);
        }
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("rofl") {
            return Ok(ReplayDelivery::Settled);
        }
        let metadata = entry.metadata().map_err(|error| error.to_string())?;
        if metadata.len() == 0 || metadata.len() > 512 * 1024 * 1024 {
            return Ok(ReplayDelivery::Settled);
        }
        let is_stable = metadata
            .modified()
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age >= Duration::from_secs(30));
        if !is_stable {
            return Ok(ReplayDelivery::Settled);
        }
        let platform_id = replay_platform_id(&path);
        let Some(game_id) = replay_game_id(&path) else {
            return Ok(ReplayDelivery::Settled);
        };
        let path_key = path.to_string_lossy().into_owned();
        let bytes = i64::try_from(metadata.len())
            .map_err(|_| "Replay size is outside the supported range".to_owned())?;
        let modified_at_millis = i64::try_from(
            metadata
                .modified()
                .map_err(|error| error.to_string())?
                .duration_since(UNIX_EPOCH)
                .map_err(|error| error.to_string())?
                .as_millis(),
        )
        .map_err(|_| "Replay modification time is outside the supported range".to_owned())?;
        if outbox
            .replay_file_handled(&path_key, bytes, modified_at_millis, clock())
            .map_err(|error| error.to_string())?
        {
            return Ok(ReplayDelivery::Settled);
        }
        let digest = replay_sha256(path.clone()).await?;
        if outbox
            .replay_handled(&digest, clock())
            .map_err(|error| error.to_string())?
        {
            outbox
                .mark_replay_file_handled(&path_key, bytes, modified_at_millis, &digest)
                .map_err(|error| error.to_string())?;
            return Ok(ReplayDelivery::Settled);
        }
        if !outbox
            .replay_retry_due(&digest, clock())
            .map_err(|error| error.to_string())?
        {
            return Ok(ReplayDelivery::Deferred);
        }
        match deliver_replay(
            backend,
            outbox,
            credential,
            diagnostics,
            &ReplayCandidate {
                game_id: &game_id,
                platform_id: platform_id.as_deref(),
                digest: &digest,
                path: &path,
                bytes: metadata.len(),
            },
            clock,
        )
        .await?
        {
            // A deferral leaves the file unhandled on purpose, so the next
            // scan offers it again.
            ReplayDelivery::Deferred => return Ok(ReplayDelivery::Deferred),
            ReplayDelivery::Unresolved(detail) => {
                return Ok(ReplayDelivery::Unresolved(detail));
            }
            ReplayDelivery::Settled => {}
        }
        outbox
            .mark_replay_file_handled(&path_key, bytes, modified_at_millis, &digest)
            .map_err(|error| error.to_string())?;
        Ok(ReplayDelivery::Settled)
    }
}

/// One discovered replay, ready to offer to the backend.
pub(super) struct ReplayCandidate<'a> {
    game_id: &'a str,
    /// Platform the filename named, when it carried one.
    platform_id: Option<&'a str>,
    digest: &'a str,
    path: &'a Path,
    bytes: u64,
}

#[cfg(test)]
mod tests;
