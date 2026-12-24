//! Reads of the SQLite catalog.

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::error::AppError;
use crate::storage::StoredRelease;

pub(crate) fn query_catalog_revision(conn: &Connection) -> Result<i64, AppError> {
    conn.query_row(
        "SELECT catalog_revision FROM registry_meta WHERE id = 1",
        [],
        |row| row.get(0),
    )
    .map_err(|err| AppError::Storage(format!("failed reading catalog_revision: {err}")))
}

pub(crate) fn query_stored_bytes(conn: &Connection) -> Result<u64, AppError> {
    let total: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM chart_releases",
            [],
            |row| row.get(0),
        )
        .map_err(|err| AppError::Storage(format!("failed summing stored bytes: {err}")))?;
    u64::try_from(total)
        .map_err(|err| AppError::Storage(format!("invalid stored byte total {total}: {err}")))
}

fn map_release_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredRelease> {
    let size_i64: i64 = row.get(6)?;
    let size_bytes = u64::try_from(size_i64).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(6, rusqlite::types::Type::Integer, Box::new(err))
    })?;
    Ok(StoredRelease {
        name: row.get(0)?,
        version: row.get(1)?,
        app_version: row.get(2)?,
        description: row.get(3)?,
        api_version: row.get(4)?,
        digest_hex: row.get(5)?,
        size_bytes,
        content_fingerprint: row.get(7)?,
        created_at: row.get(8)?,
        archive_filename: row.get(9)?,
    })
}

pub(crate) fn query_all_releases(conn: &Connection) -> Result<Vec<StoredRelease>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT name, version, app_version, description, api_version,
                    digest_hex, size_bytes, content_fingerprint, created_at, archive_filename
             FROM chart_releases",
        )
        .map_err(|err| AppError::Storage(format!("sqlite prepare failed: {err}")))?;
    let rows = stmt
        .query_map([], map_release_row)
        .map_err(|err| AppError::Storage(format!("sqlite query failed: {err}")))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| AppError::Storage(format!("sqlite row decode failed: {err}")))?);
    }
    Ok(out)
}

pub(crate) fn query_releases_by_name(
    conn: &Connection,
    name: &str,
) -> Result<Vec<StoredRelease>, AppError> {
    let mut stmt = conn
        .prepare(
            "SELECT name, version, app_version, description, api_version,
                    digest_hex, size_bytes, content_fingerprint, created_at, archive_filename
             FROM chart_releases
             WHERE name = ?1",
        )
        .map_err(|err| AppError::Storage(format!("sqlite prepare failed: {err}")))?;
    let rows = stmt
        .query_map(params![name], map_release_row)
        .map_err(|err| AppError::Storage(format!("sqlite query failed: {err}")))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|err| AppError::Storage(format!("sqlite row decode failed: {err}")))?);
    }
    Ok(out)
}

pub(crate) fn query_existing_release(
    conn: &Connection,
    name: &str,
    version: &str,
) -> Result<Option<StoredRelease>, AppError> {
    conn.query_row(
        "SELECT name, version, app_version, description, api_version,
                digest_hex, size_bytes, content_fingerprint, created_at, archive_filename
         FROM chart_releases
         WHERE name = ?1 AND version = ?2",
        params![name, version],
        map_release_row,
    )
    .optional()
    .map_err(|err| AppError::Storage(format!("sqlite query failed: {err}")))
}

pub(crate) fn query_release_by_filename(
    conn: &Connection,
    filename: &str,
) -> Result<Option<StoredRelease>, AppError> {
    conn.query_row(
        "SELECT name, version, app_version, description, api_version,
                digest_hex, size_bytes, content_fingerprint, created_at, archive_filename
         FROM chart_releases
         WHERE archive_filename = ?1",
        params![filename],
        map_release_row,
    )
    .optional()
    .map_err(|err| AppError::Storage(format!("sqlite query failed: {err}")))
}
