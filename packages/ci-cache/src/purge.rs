use rusqlite::params;

use crate::store::{CacheStore, StoreError, hour_bucket, now_unix_secs};

pub const DEFAULT_PURGE_BATCH_SIZE: usize = 500;
pub const MAX_PURGE_BATCH_SIZE: usize = 2_000;
pub const MAX_PURGE_SAMPLE_KEYS: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PurgeOutcome {
    pub matched_entries: u64,
    pub matched_bytes: u64,
    pub deleted_entries: u64,
    pub deleted_bytes: u64,
    pub remaining_entries: u64,
    pub has_more: bool,
    pub sample_keys: Vec<String>,
}

struct PurgeCandidate {
    key: String,
    protocol: String,
    size_bytes: u64,
}

async fn load_namespace_purge_candidates(
    store: &CacheStore,
    namespace: &str,
    limit: usize,
) -> Result<(u64, u64, Vec<PurgeCandidate>), StoreError> {
    let reader = store.next_reader();
    let ns_query = namespace.to_owned();
    let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);

    tokio::task::spawn_blocking(
        move || -> Result<(u64, u64, Vec<PurgeCandidate>), StoreError> {
            let conn = reader.lock().map_err(|_| StoreError::Poisoned)?;
            let (count_raw, bytes_raw): (i64, i64) = conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0)
                 FROM entries
                 WHERE namespace = ?1",
                params![ns_query],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let mut stmt = conn.prepare(
                "SELECT key, protocol, size_bytes
                 FROM entries
                 WHERE namespace = ?1
                 ORDER BY last_accessed_at ASC, key ASC
                 LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![ns_query, limit_i64], |row| {
                    let size_raw: i64 = row.get(2)?;
                    Ok(PurgeCandidate {
                        key: row.get::<_, String>(0)?,
                        protocol: row.get::<_, String>(1)?,
                        size_bytes: u64::try_from(size_raw.max(0)).unwrap_or(0),
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok((
                u64::try_from(count_raw.max(0)).unwrap_or(0),
                u64::try_from(bytes_raw.max(0)).unwrap_or(0),
                rows,
            ))
        },
    )
    .await?
}

impl CacheStore {
    /// Inspects a single namespace for a guarded purge dry run without mutating
    /// SQLite or deleting any blob files.
    pub async fn dry_run_purge_namespace(
        &self,
        namespace: &str,
        batch_size: usize,
    ) -> Result<PurgeOutcome, StoreError> {
        let sample_limit = batch_size.min(MAX_PURGE_SAMPLE_KEYS);
        let (matched_entries, matched_bytes, candidates) =
            load_namespace_purge_candidates(self, namespace, sample_limit).await?;
        let batch_cap = u64::try_from(batch_size).unwrap_or(u64::MAX);
        Ok(PurgeOutcome {
            matched_entries,
            matched_bytes,
            deleted_entries: 0,
            deleted_bytes: 0,
            remaining_entries: matched_entries,
            has_more: matched_entries > batch_cap,
            sample_keys: candidates.into_iter().map(|c| c.key).collect(),
        })
    }

    /// Deletes up to `batch_size` entries from a single namespace, removing blob
    /// files on disk and their SQLite index rows in one bounded transaction.
    pub async fn purge_namespace_batch(
        &self,
        namespace: &str,
        batch_size: usize,
    ) -> Result<PurgeOutcome, StoreError> {
        self.flush_pending_deltas().await?;
        let (matched_entries, matched_bytes, candidates) =
            load_namespace_purge_candidates(self, namespace, batch_size).await?;

        if candidates.is_empty() {
            return Ok(PurgeOutcome {
                matched_entries,
                matched_bytes,
                deleted_entries: 0,
                deleted_bytes: 0,
                remaining_entries: matched_entries,
                has_more: false,
                sample_keys: Vec::new(),
            });
        }

        let sample_keys: Vec<String> = candidates
            .iter()
            .take(MAX_PURGE_SAMPLE_KEYS)
            .map(|c| c.key.clone())
            .collect();
        let candidate_bytes: u64 = candidates
            .iter()
            .fold(0_u64, |acc, c| acc.saturating_add(c.size_bytes));
        let candidate_count = u64::try_from(candidates.len()).unwrap_or(u64::MAX);
        let batch_items: Vec<(String, String, String)> = candidates
            .into_iter()
            .map(|c| (namespace.to_owned(), c.key, c.protocol))
            .collect();

        let bucket = hour_bucket(now_unix_secs());
        let deleted_by_ns = self.delete_batch(&batch_items, bucket).await?;
        let deleted_entries = deleted_by_ns.get(namespace).copied().unwrap_or(0);
        let deleted_bytes = if deleted_entries == candidate_count {
            candidate_bytes
        } else if candidate_count == 0 {
            0
        } else {
            candidate_bytes
                .saturating_mul(deleted_entries)
                .checked_div(candidate_count)
                .unwrap_or(0)
        };

        let remaining_entries = matched_entries.saturating_sub(deleted_entries);
        Ok(PurgeOutcome {
            matched_entries,
            matched_bytes,
            deleted_entries,
            deleted_bytes,
            remaining_entries,
            has_more: remaining_entries > 0,
            sample_keys,
        })
    }
}
