//! Virtual keys in the PostgreSQL and in-memory stores.

use super::{PostgresStore, map_sqlx_err};
use crate::auth::constant_time_eq;
use crate::types::admin::VirtualKeyPatch;
use crate::types::{CreateVirtualKeyInput, GatewayError, VirtualKeyRecord};
use chrono::{DateTime, Utc};
use sqlx::Row;
use sqlx::postgres::PgRow;
use sqlx::types::Json;
use uuid::Uuid;

const KEY_COLUMNS: &str = "id, name, key_prefix, key_hash, workload, owner, allowed_providers, \
    allowed_models, rpm_limit, tpm_limit, enabled, created_at, revoked_at, expires_at, \
    description, tags, last_used_at, rotated_at, previous_key_hash, previous_key_expires_at";

fn column<'r, T>(row: &'r PgRow, name: &str) -> Result<T, GatewayError>
where
    T: sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres>,
{
    row.try_get(name)
        .map_err(|err| GatewayError::Storage(format!("decode {name}: {err}")))
}

fn row_to_virtual_key(row: &PgRow) -> Result<VirtualKeyRecord, GatewayError> {
    Ok(VirtualKeyRecord {
        id: column(row, "id")?,
        name: column(row, "name")?,
        key_prefix: column(row, "key_prefix")?,
        key_hash: column(row, "key_hash")?,
        workload: column(row, "workload")?,
        owner: column(row, "owner")?,
        allowed_providers: column::<Json<_>>(row, "allowed_providers")?.0,
        allowed_models: column::<Json<_>>(row, "allowed_models")?.0,
        rpm_limit: column(row, "rpm_limit")?,
        tpm_limit: column(row, "tpm_limit")?,
        enabled: column(row, "enabled")?,
        created_at: column(row, "created_at")?,
        revoked_at: column(row, "revoked_at")?,
        expires_at: column(row, "expires_at")?,
        description: column(row, "description")?,
        tags: column::<Json<_>>(row, "tags")?.0,
        last_used_at: column(row, "last_used_at")?,
        rotated_at: column(row, "rotated_at")?,
        previous_key_hash: column(row, "previous_key_hash")?,
        previous_key_expires_at: column(row, "previous_key_expires_at")?,
    })
}

pub(super) fn new_key(
    input: CreateVirtualKeyInput,
    key_prefix: String,
    key_hash: String,
) -> VirtualKeyRecord {
    VirtualKeyRecord {
        id: Uuid::new_v4(),
        name: input.name,
        key_prefix,
        key_hash,
        workload: input.workload,
        owner: input.owner,
        allowed_providers: input.allowed_providers,
        allowed_models: input.allowed_models,
        rpm_limit: input.rpm_limit,
        tpm_limit: input.tpm_limit,
        enabled: true,
        created_at: Utc::now(),
        revoked_at: None,
        expires_at: input.expires_at,
        description: input.description,
        tags: input.tags,
        last_used_at: None,
        rotated_at: None,
        previous_key_hash: None,
        previous_key_expires_at: None,
    }
}

impl VirtualKeyRecord {
    /// Whether `key_hash` is the current secret, or the last one within its grace period.
    pub(crate) fn accepts_hash(&self, key_hash: &str) -> bool {
        let previous = self.previous_key_hash.as_deref().filter(|_| {
            self.previous_key_expires_at
                .is_some_and(|at| at > Utc::now())
        });
        constant_time_eq(key_hash, &self.key_hash)
            || previous.is_some_and(|previous| constant_time_eq(key_hash, previous))
    }
}

pub(super) fn key_not_found(id: Uuid) -> GatewayError {
    GatewayError::NotFound(format!("virtual key {id} not found"))
}

impl PostgresStore {
    pub(super) async fn find_key(
        &self,
        key_hash: &str,
    ) -> Result<Option<VirtualKeyRecord>, GatewayError> {
        sqlx::query(&format!(
            "SELECT {KEY_COLUMNS} FROM virtual_keys WHERE key_hash = $1 \
             OR (previous_key_hash = $1 AND previous_key_expires_at > NOW())"
        ))
        .bind(key_hash)
        .fetch_optional(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("find_virtual_key_by_hash", err))?
        .as_ref()
        .map(row_to_virtual_key)
        .transpose()
    }

    pub(super) async fn list_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
        sqlx::query(&format!(
            "SELECT {KEY_COLUMNS} FROM virtual_keys WHERE deleted_at IS NULL \
             ORDER BY created_at DESC"
        ))
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_virtual_keys", err))?
        .iter()
        .map(row_to_virtual_key)
        .collect()
    }

    pub(super) async fn insert_key(
        &self,
        key: VirtualKeyRecord,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        let db_error = |err| map_sqlx_err("create_virtual_key", err);
        let mut tx = self.policy_change().await?;
        let row = sqlx::query(&format!(
            "INSERT INTO virtual_keys (id, name, key_prefix, key_hash, workload, owner, \
             allowed_providers, allowed_models, rpm_limit, tpm_limit, enabled, created_at, \
             expires_at, description, tags) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, $11, $12, $13, $14) \
             RETURNING {KEY_COLUMNS}"
        ))
        .bind(key.id)
        .bind(key.name)
        .bind(key.key_prefix)
        .bind(key.key_hash)
        .bind(key.workload)
        .bind(key.owner)
        .bind(Json(key.allowed_providers))
        .bind(Json(key.allowed_models))
        .bind(key.rpm_limit)
        .bind(key.tpm_limit)
        .bind(key.created_at)
        .bind(key.expires_at)
        .bind(key.description)
        .bind(Json(key.tags))
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        row_to_virtual_key(&row)
    }

    pub(super) async fn set_key_enabled(
        &self,
        id: Uuid,
        enabled: bool,
    ) -> Result<(), GatewayError> {
        let db_error = |err| map_sqlx_err("set_virtual_key_enabled", err);
        let mut tx = self.policy_change().await?;
        let result = sqlx::query(
            "UPDATE virtual_keys \
             SET enabled = $2, \
                 revoked_at = CASE WHEN $2 THEN NULL ELSE COALESCE(revoked_at, NOW()) END \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .bind(enabled)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        if result.rows_affected() == 0 {
            return Err(key_not_found(id));
        }
        tx.commit().await.map_err(db_error)
    }

    /// Replicas agree on a minute's precision without a write per request.
    pub(super) async fn touch_key(&self, id: Uuid) -> Result<(), GatewayError> {
        sqlx::query(
            "UPDATE virtual_keys SET last_used_at = NOW() \
             WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '1 minute')",
        )
        .bind(id)
        .execute(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("touch_virtual_key", err))?;
        Ok(())
    }

    pub(super) async fn patch_key(
        &self,
        id: Uuid,
        patch: VirtualKeyPatch,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        let db_error = |err| map_sqlx_err("update_virtual_key", err);
        let mut tx = self.policy_change().await?;
        let row = sqlx::query(&format!(
            "UPDATE virtual_keys SET \
               description = COALESCE($2, description), \
               tags = COALESCE($3, tags), \
               workload = COALESCE($4, workload), \
               owner = COALESCE($5, owner), \
               allowed_providers = COALESCE($6, allowed_providers), \
               allowed_models = COALESCE($7, allowed_models), \
               rpm_limit = CASE WHEN $8 THEN $9 ELSE rpm_limit END, \
               tpm_limit = CASE WHEN $10 THEN $11 ELSE tpm_limit END, \
               expires_at = CASE WHEN $12 THEN $13 ELSE expires_at END \
             WHERE id = $1 AND deleted_at IS NULL RETURNING {KEY_COLUMNS}"
        ))
        .bind(id)
        .bind(patch.description)
        .bind(patch.tags.map(Json))
        .bind(patch.workload)
        .bind(patch.owner)
        .bind(patch.allowed_providers.map(Json))
        .bind(patch.allowed_models.map(Json))
        .bind(patch.rpm_limit.is_some())
        .bind(patch.rpm_limit.flatten())
        .bind(patch.tpm_limit.is_some())
        .bind(patch.tpm_limit.flatten())
        .bind(patch.expires_at.is_some())
        .bind(patch.expires_at.flatten())
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?
        .ok_or_else(|| key_not_found(id))?;
        tx.commit().await.map_err(db_error)?;
        row_to_virtual_key(&row)
    }

    pub(super) async fn rotate_key(
        &self,
        id: Uuid,
        key_prefix: String,
        key_hash: String,
        previous_expires_at: Option<DateTime<Utc>>,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        let db_error = |err| map_sqlx_err("rotate_virtual_key", err);
        let mut tx = self.policy_change().await?;
        let row = sqlx::query(&format!(
            "UPDATE virtual_keys SET \
               previous_key_hash = CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE key_hash END, \
               previous_key_expires_at = $4, key_prefix = $2, key_hash = $3, \
               rotated_at = clock_timestamp() \
             WHERE id = $1 AND deleted_at IS NULL RETURNING {KEY_COLUMNS}"
        ))
        .bind(id)
        .bind(key_prefix)
        .bind(key_hash)
        .bind(previous_expires_at)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?
        .ok_or_else(|| key_not_found(id))?;
        tx.commit().await.map_err(db_error)?;
        row_to_virtual_key(&row)
    }

    pub(super) async fn delete_key(&self, id: Uuid) -> Result<(), GatewayError> {
        let db_error = |err| map_sqlx_err("delete_virtual_key", err);
        let mut tx = self.policy_change().await?;
        let result = sqlx::query(
            "UPDATE virtual_keys SET enabled = FALSE, revoked_at = COALESCE(revoked_at, NOW()), \
               deleted_at = NOW(), key_hash = 'deleted:' || id::text, \
               name = name || ' (deleted ' || left(id::text, 8) || ')', \
               previous_key_hash = NULL, previous_key_expires_at = NULL \
             WHERE id = $1 AND deleted_at IS NULL",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        if result.rows_affected() == 0 {
            return Err(key_not_found(id));
        }
        sqlx::query("DELETE FROM budgets WHERE virtual_key_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }
}
