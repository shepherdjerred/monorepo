use super::{BatchLedger, OwnedBatch, OwnedBatchRow, db_error};
use crate::types::GatewayError;
use serde::Serialize;
use uuid::Uuid;

const MAX_ACTIVE_RECONCILIATIONS: i64 = 2;
const LEASE_SECONDS: i32 = 180;

pub(crate) struct ReconciliationLease {
    pub(crate) batch: OwnedBatch,
    token: Uuid,
}

#[derive(Serialize)]
pub(crate) struct ReconciliationStatus {
    active: i64,
    failed: Vec<Uuid>,
    unresolved_submissions: i64,
}

impl BatchLedger {
    pub(crate) async fn claim_due(&self) -> Result<Option<ReconciliationLease>, GatewayError> {
        let mut transaction = self.pool.begin().await.map_err(db_error)?;
        // Serialize the capacity check across gateway replicas. The transaction
        // holds the lock for one claim and releases it before the provider call.
        sqlx::query(
            "SELECT pg_advisory_xact_lock(hashtextextended('anthropic_batch_reconciliation', 0))",
        )
        .execute(&mut *transaction)
        .await
        .map_err(db_error)?;
        let token = Uuid::new_v4();
        let batch = sqlx::query_as::<_, OwnedBatchRow>(
            "WITH due AS (
               SELECT id FROM anthropic_batches
               WHERE provider_batch_id IS NOT NULL AND settled_at IS NULL
                 AND next_probe_at <= NOW()
                 AND (reconcile_lease_until IS NULL OR reconcile_lease_until <= NOW())
                 AND (SELECT COUNT(*) FROM anthropic_batches WHERE reconcile_lease_until > NOW()) < $1
               ORDER BY next_probe_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
             ) UPDATE anthropic_batches batch
               SET reconcile_failed = batch.reconcile_failed OR batch.reconcile_lease_token IS NOT NULL,
                   reconcile_lease_token = $2,
                   reconcile_lease_until = NOW() + make_interval(secs => $3::int)
             FROM due WHERE batch.id = due.id
             RETURNING batch.id, batch.virtual_key_id, batch.caller, batch.host, batch.anthropic_version,
                       batch.anthropic_beta, batch.provider_batch_id, batch.ended_at, batch.settled_at",
        )
        .bind(MAX_ACTIVE_RECONCILIATIONS)
        .bind(token)
        .bind(LEASE_SECONDS)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(db_error)?;
        transaction.commit().await.map_err(db_error)?;
        Ok(batch.map(|row| ReconciliationLease {
            batch: OwnedBatch::from(row),
            token,
        }))
    }

    pub(crate) async fn renew_reconciliation(
        &self,
        lease: &ReconciliationLease,
    ) -> Result<(), GatewayError> {
        let result = sqlx::query(
            "UPDATE anthropic_batches SET reconcile_lease_until = NOW() + make_interval(secs => $3::int)
             WHERE id = $1 AND reconcile_lease_token = $2 AND reconcile_lease_until > NOW()",
        )
        .bind(lease.batch.id)
        .bind(lease.token)
        .bind(LEASE_SECONDS)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        if result.rows_affected() == 1 {
            Ok(())
        } else {
            Err(GatewayError::Storage(
                "Anthropic batch reconciliation lost its lease".to_owned(),
            ))
        }
    }

    pub(crate) async fn finish_reconciliation(
        &self,
        lease: &ReconciliationLease,
        failed: bool,
    ) -> Result<(), GatewayError> {
        sqlx::query(
            "UPDATE anthropic_batches
             SET reconcile_lease_token = NULL, reconcile_lease_until = NULL,
                 reconcile_failed = $3 AND settled_at IS NULL,
                 next_probe_at = NOW() + INTERVAL '15 minutes'
             WHERE id = $1 AND reconcile_lease_token = $2",
        )
        .bind(lease.batch.id)
        .bind(lease.token)
        .bind(failed)
        .execute(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(())
    }

    pub(crate) async fn reconciliation_status(&self) -> Result<ReconciliationStatus, GatewayError> {
        let (active, failed, unresolved_submissions) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM anthropic_batches WHERE reconcile_lease_until > NOW()),
               ARRAY(SELECT id FROM anthropic_batches WHERE settled_at IS NULL
                   AND (reconcile_failed OR reconcile_lease_until <= NOW())
                   ORDER BY next_probe_at, id LIMIT 20),
               (SELECT COUNT(*) FROM anthropic_batches WHERE provider_batch_id IS NULL
                   AND released_at IS NULL AND reserved_at < NOW() - INTERVAL '5 minutes')",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(db_error)?;
        Ok(ReconciliationStatus {
            active,
            failed,
            unresolved_submissions,
        })
    }
}
