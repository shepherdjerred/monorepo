//! The data directory's files outside SQLite: the lock that lets two server
//! processes share it, the staging area, and directory durability.

use std::fs::{self, File};
use std::io::{ErrorKind, Write as _};
use std::path::Path;

use rusqlite::Connection;

use crate::archive::is_valid_archive_filename;
use crate::error::AppError;
use crate::queries::query_all_releases;

const PROBE_EXTENSION: &str = "probe";

/// The data directory's lock file. During a rolling update the old and the new
/// server run against the same data directory, so every mutation of it (an
/// upload from its first lookup to its commit, and startup's staging cleanup,
/// schema setup and blob reconciliation) holds an exclusive `flock` on this
/// file. The kernel releases the lock when its holder exits, so a crashed
/// process never leaves it held.
pub const DATA_DIR_LOCK_FILE: &str = "charts.lock";

/// An exclusive `flock` on the data directory's lock file, released when the
/// guard drops and closes the descriptor.
pub(crate) struct DataDirLock {
    _file: File,
}

pub(crate) fn lock_data_dir(lock_path: &Path) -> Result<DataDirLock, AppError> {
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|err| {
            AppError::Storage(format!(
                "failed opening data-dir lock '{}': {err}",
                lock_path.display()
            ))
        })?;
    file.lock().map_err(|err| {
        AppError::Storage(format!(
            "failed locking data dir via '{}': {err}",
            lock_path.display()
        ))
    })?;
    Ok(DataDirLock { _file: file })
}

/// Requires the data-dir lock: `.part` files belong to an upload that holds
/// it, so under the lock every one is orphaned. `.probe` files belong to the
/// lock-free readiness probe of any live server, which tolerates their removal;
/// one that the other server removed first is skipped.
pub(crate) fn clean_staging_files(staging_dir: &Path) -> Result<(), AppError> {
    let entries = fs::read_dir(staging_dir).map_err(|err| {
        AppError::Storage(format!(
            "failed reading staging dir '{}': {err}",
            staging_dir.display()
        ))
    })?;
    for entry_result in entries {
        let entry = entry_result
            .map_err(|err| AppError::Storage(format!("failed reading staging entry: {err}")))?;
        let path = entry.path();
        let Some(extension) = path.extension() else {
            continue;
        };
        let is_probe = extension == PROBE_EXTENSION;
        if extension != "part" && !is_probe {
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(err) if is_probe && err.kind() == ErrorKind::NotFound => {}
            Err(err) => {
                return Err(AppError::Storage(format!(
                    "failed removing orphaned staging file '{}': {err}",
                    path.display()
                )));
            }
        }
    }
    Ok(())
}

/// Proves the staging directory is writable. The probe takes no lock, so its
/// file is uniquely named (another server on this data directory may share
/// the PID) and may be removed first by that server's startup cleanup.
pub(crate) fn probe_staging_dir(staging_dir: &Path) -> Result<(), AppError> {
    let mut probe = tempfile::Builder::new()
        .prefix(".readyz-")
        .suffix(&format!(".{PROBE_EXTENSION}"))
        .tempfile_in(staging_dir)
        .map_err(|err| {
            AppError::Unavailable(format!("staging directory is not writable: {err}"))
        })?;
    probe
        .write_all(b"ok")
        .map_err(|err| AppError::Unavailable(format!("staging write failed: {err}")))?;
    match probe.close() {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => {
            return Err(AppError::Unavailable(format!(
                "staging cleanup failed: {err}"
            )));
        }
    }
    Ok(())
}

pub(crate) fn write_and_sync_staging(
    staging_path: &Path,
    raw_bytes: &[u8],
) -> Result<(), AppError> {
    let mut file = File::create(staging_path).map_err(|err| {
        AppError::Storage(format!(
            "failed creating staging file '{}': {err}",
            staging_path.display()
        ))
    })?;
    if let Err(err) = file.write_all(raw_bytes).and_then(|()| file.sync_all()) {
        let _ = fs::remove_file(staging_path);
        return Err(AppError::Storage(format!(
            "failed writing staging file '{}': {err}",
            staging_path.display()
        )));
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn sync_directory(dir: &Path) -> Result<(), AppError> {
    let handle = File::open(dir).map_err(|err| {
        AppError::Storage(format!(
            "failed opening directory '{}' for sync: {err}",
            dir.display()
        ))
    })?;
    handle.sync_all().map_err(|err| {
        AppError::Storage(format!(
            "failed syncing directory '{}': {err}",
            dir.display()
        ))
    })
}

#[cfg(not(unix))]
pub(crate) fn sync_directory(_dir: &Path) -> Result<(), AppError> {
    Ok(())
}

pub(crate) fn reconcile_blobs_on_startup(
    conn: &Connection,
    blobs_dir: &Path,
) -> Result<(), AppError> {
    let rows = query_all_releases(conn)?;
    for row in rows {
        if !is_valid_archive_filename(&row.archive_filename) {
            return Err(AppError::Storage(format!(
                "corrupt archive_filename '{}' in SQLite for {}@{}",
                row.archive_filename, row.name, row.version
            )));
        }
        let blob_path = blobs_dir.join(&row.archive_filename);
        let meta = fs::metadata(&blob_path).map_err(|err| {
            AppError::Storage(format!(
                "startup reconciliation failed: missing blob '{}' for {}@{}: {err}",
                blob_path.display(),
                row.name,
                row.version
            ))
        })?;
        if !meta.is_file() {
            return Err(AppError::Storage(format!(
                "startup reconciliation failed: '{}' is not a regular file",
                blob_path.display()
            )));
        }
        if meta.len() != row.size_bytes {
            return Err(AppError::Storage(format!(
                "startup reconciliation failed: blob '{}' has size {} bytes, expected {} bytes",
                blob_path.display(),
                meta.len(),
                row.size_bytes
            )));
        }
    }
    Ok(())
}
