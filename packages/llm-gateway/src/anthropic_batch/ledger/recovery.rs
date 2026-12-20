use super::{BatchLedger, OwnedBatch, db_error, require_batch};
use crate::types::GatewayError;
use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

type UnresolvedBatchRow = (Uuid, Uuid, String, DateTime<Utc>, i64, f64);

#[derive(Serialize)]
pub(crate) struct UnresolvedBatch {
    reservation_id: Uuid,
    virtual_key_id: Uuid,
    caller: String,
    reserved_at: DateTime<Utc>,
    item_count: i64,
    reserved_cost_usd: f64,
}

impl BatchLedger {
    pub(crate) async fn list_unresolved(&self) -> Result<Vec<UnresolvedBatch>, GatewayError> {
        sqlx::query_as::<_, UnresolvedBatchRow>(
            "SELECT batch.id, batch.virtual_key_id, batch.caller, batch.reserved_at,
                    COUNT(item.custom_id), SUM(item.reserved_cost_usd)
             FROM anthropic_batches batch JOIN anthropic_batch_items item ON item.batch_id = batch.id
             WHERE batch.provider_batch_id IS NULL AND batch.released_at IS NULL
               AND batch.reserved_at < NOW() - INTERVAL '5 minutes'
             GROUP BY batch.id ORDER BY batch.reserved_at, batch.id LIMIT 50",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(db_error)
        .map(|rows| {
            rows.into_iter().map(|(reservation_id, virtual_key_id, caller, reserved_at, item_count, reserved_cost_usd)| {
                UnresolvedBatch { reservation_id, virtual_key_id, caller, reserved_at, item_count, reserved_cost_usd }
            }).collect()
        })
    }

    pub(crate) async fn recovery_target(
        &self,
        id: Uuid,
        owner: Uuid,
        provider_id: &str,
    ) -> Result<(OwnedBatch, DateTime<Utc>), GatewayError> {
        let result = sqlx::query_as::<_, (String, String, String, Option<String>, DateTime<Utc>)>(
            "SELECT caller, host, anthropic_version, anthropic_beta, reserved_at FROM anthropic_batches
             WHERE id = $1 AND virtual_key_id = $2 AND provider_batch_id IS NULL AND released_at IS NULL
               AND reserved_at < NOW() - INTERVAL '5 minutes'",
        )
        .bind(id)
        .bind(owner)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_error)?;
        let Some((caller, host, version, beta, reserved_at)) = result else {
            return Err(GatewayError::NotFound(
                "unresolved Anthropic batch reservation not found".to_owned(),
            ));
        };
        Ok((
            OwnedBatch {
                id,
                owner,
                caller,
                host,
                version,
                beta,
                provider_id: provider_id.to_owned(),
                ended_at: None,
                settled_at: None,
            },
            reserved_at,
        ))
    }

    pub(crate) async fn recover_attachment(
        &self,
        id: Uuid,
        owner: Uuid,
        provider_id: &str,
        evidence: &str,
    ) -> Result<(), GatewayError> {
        let changed = sqlx::query(
            "UPDATE anthropic_batches SET provider_batch_id = $3, recovery_note = $4, next_probe_at = NOW()
             WHERE id = $1 AND virtual_key_id = $2 AND provider_batch_id IS NULL AND released_at IS NULL
               AND reserved_at < NOW() - INTERVAL '5 minutes'",
        )
        .bind(id)
        .bind(owner)
        .bind(provider_id)
        .bind(evidence)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        require_batch(changed.rows_affected())
    }

    pub(crate) async fn recover_release(
        &self,
        id: Uuid,
        owner: Uuid,
        evidence: &str,
    ) -> Result<(), GatewayError> {
        let changed = sqlx::query(
            "UPDATE anthropic_batches SET released_at = NOW(), recovery_note = $3
             WHERE id = $1 AND virtual_key_id = $2 AND provider_batch_id IS NULL AND released_at IS NULL
               AND reserved_at < NOW() - INTERVAL '5 minutes'",
        )
        .bind(id)
        .bind(owner)
        .bind(evidence)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        require_batch(changed.rows_affected())
    }
}
