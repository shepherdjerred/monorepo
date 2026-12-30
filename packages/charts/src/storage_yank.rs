use rusqlite::{Connection, TransactionBehavior, params};

use crate::error::AppError;
use crate::queries::query_existing_release;
use crate::storage::{ChartStore, StoredRelease, current_rfc3339_utc};

#[derive(Clone, Debug)]
pub enum YankMutationOutcome {
    Yanked(StoredRelease),
    AlreadyYanked(StoredRelease),
}

#[derive(Clone, Debug)]
pub enum UnyankMutationOutcome {
    Unyanked(StoredRelease),
    AlreadyActive(StoredRelease),
}

impl ChartStore {
    /// Marks `(name, version)` as yanked so it is hidden from `index.yaml` and
    /// default catalog listings while keeping its `.tgz` archive intact on disk.
    pub async fn yank_release(
        &self,
        name: &str,
        version: &str,
        reason: Option<&str>,
    ) -> Result<YankMutationOutcome, AppError> {
        let _locks = self.acquire_write_locks().await?;
        let yanked_at = current_rfc3339_utc()?;
        let normalized_reason = reason.map(str::trim).filter(|s| !s.is_empty());

        let outcome = {
            let mut conn = self.lock_db()?;
            let Some(existing) = query_existing_release(&conn, name, version)? else {
                return Err(AppError::NotFound(format!(
                    "chart release '{name}@{version}' not found"
                )));
            };
            if existing.yanked_at.is_some() {
                return Ok(YankMutationOutcome::AlreadyYanked(existing));
            }

            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| {
                    AppError::Storage(format!("failed starting yank transaction: {err}"))
                })?;
            tx.execute(
                "UPDATE chart_releases
                 SET yanked_at = ?1, yank_reason = ?2
                 WHERE name = ?3 AND version = ?4",
                params![yanked_at, normalized_reason, name, version],
            )
            .map_err(|err| AppError::Storage(format!("failed marking chart yanked: {err}")))?;
            tx.execute(
                "UPDATE registry_meta SET catalog_revision = catalog_revision + 1 WHERE id = 1",
                [],
            )
            .map_err(|err| AppError::Storage(format!("failed bumping catalog revision: {err}")))?;
            tx.commit()
                .map_err(|err| AppError::Storage(format!("failed committing yank: {err}")))?;

            let mut updated = existing;
            updated.yanked_at = Some(yanked_at);
            updated.yank_reason = normalized_reason.map(str::to_owned);
            YankMutationOutcome::Yanked(updated)
        };

        self.invalidate_index_cache();
        Ok(outcome)
    }

    /// Restores a yanked `(name, version)` to `index.yaml` and default listings.
    pub async fn unyank_release(
        &self,
        name: &str,
        version: &str,
    ) -> Result<UnyankMutationOutcome, AppError> {
        let _locks = self.acquire_write_locks().await?;

        let outcome = {
            let mut conn = self.lock_db()?;
            let Some(existing) = query_existing_release(&conn, name, version)? else {
                return Err(AppError::NotFound(format!(
                    "chart release '{name}@{version}' not found"
                )));
            };
            if existing.yanked_at.is_none() {
                return Ok(UnyankMutationOutcome::AlreadyActive(existing));
            }

            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| {
                    AppError::Storage(format!("failed starting unyank transaction: {err}"))
                })?;
            tx.execute(
                "UPDATE chart_releases
                 SET yanked_at = NULL, yank_reason = NULL
                 WHERE name = ?1 AND version = ?2",
                params![name, version],
            )
            .map_err(|err| AppError::Storage(format!("failed clearing chart yank: {err}")))?;
            tx.execute(
                "UPDATE registry_meta SET catalog_revision = catalog_revision + 1 WHERE id = 1",
                [],
            )
            .map_err(|err| AppError::Storage(format!("failed bumping catalog revision: {err}")))?;
            tx.commit()
                .map_err(|err| AppError::Storage(format!("failed committing unyank: {err}")))?;

            let mut updated = existing;
            updated.yanked_at = None;
            updated.yank_reason = None;
            UnyankMutationOutcome::Unyanked(updated)
        };

        self.invalidate_index_cache();
        Ok(outcome)
    }
}

pub(crate) fn migrate_yank_columns(conn: &Connection) -> Result<(), AppError> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(chart_releases)")
        .map_err(|err| {
            AppError::Storage(format!("failed inspecting chart_releases schema: {err}"))
        })?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| AppError::Storage(format!("failed reading chart_releases columns: {err}")))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| {
            AppError::Storage(format!("failed decoding chart_releases columns: {err}"))
        })?;

    if !columns.iter().any(|col| col == "yanked_at") {
        conn.execute("ALTER TABLE chart_releases ADD COLUMN yanked_at TEXT", [])
            .map_err(|err| AppError::Storage(format!("failed adding yanked_at column: {err}")))?;
    }
    if !columns.iter().any(|col| col == "yank_reason") {
        conn.execute("ALTER TABLE chart_releases ADD COLUMN yank_reason TEXT", [])
            .map_err(|err| AppError::Storage(format!("failed adding yank_reason column: {err}")))?;
    }
    Ok(())
}
