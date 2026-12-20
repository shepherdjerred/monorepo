use super::BatchProxy;
use crate::anthropic_batch::ledger::{ReconciliationLease, ReconciliationStatus};
use crate::types::GatewayError;
use serde::Serialize;
use std::time::Duration;
use tokio::time::{Instant, timeout};

const MAX_STARTS_PER_INVOCATION: usize = 2;
const RENEWAL_INTERVAL: Duration = Duration::from_secs(30);
const PROGRESS_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Serialize)]
pub(crate) struct BatchReconciliation {
    pub(crate) started: usize,
    #[serde(flatten)]
    status: ReconciliationStatus,
}

impl BatchProxy {
    pub(crate) async fn reconcile_due(&self) -> Result<BatchReconciliation, GatewayError> {
        let mut started = 0;
        for _ in 0..MAX_STARTS_PER_INVOCATION {
            let Some(lease) = self.ledger.claim_due().await? else {
                break;
            };
            let worker = self.clone();
            tokio::spawn(async move { worker.run_reconciliation(lease).await });
            started += 1;
        }
        let status = self.ledger.reconciliation_status().await?;
        Ok(BatchReconciliation { started, status })
    }

    async fn run_reconciliation(&self, lease: ReconciliationLease) {
        let id = lease.batch.id;
        let outcome = self.reconcile_batch(&lease).await;
        if let Err(error) = &outcome {
            tracing::warn!(%id, %error, "Anthropic batch settlement deferred");
        }
        if let Err(error) = self
            .ledger
            .finish_reconciliation(&lease, outcome.is_err())
            .await
        {
            tracing::error!(%id, %error, "Anthropic batch reconciliation lease release failed");
        }
    }

    async fn reconcile_batch(&self, lease: &ReconciliationLease) -> Result<(), GatewayError> {
        let batch = &lease.batch;
        let metadata = self.get_metadata(batch).await?;
        if !metadata.status.is_success() {
            return Err(GatewayError::Upstream(format!(
                "Anthropic batch metadata HTTP {}",
                metadata.status
            )));
        }
        let Some(ended_at) = metadata.batch()?.ended_at else {
            return Ok(());
        };
        self.ledger.renew_reconciliation(lease).await?;
        let response = self.open_results(batch).await?;
        if !response.status().is_success() {
            return Err(GatewayError::Upstream(format!(
                "Anthropic batch results HTTP {}",
                response.status()
            )));
        }
        let mut results = self
            .settling_results(batch.clone(), ended_at, response)
            .await?;
        self.ledger.renew_reconciliation(lease).await?;
        let mut renew_at = Instant::now() + RENEWAL_INTERVAL;
        loop {
            // Bound each stalled read or chunk settlement. Forward progress can
            // continue under the same lease for as long as the valid file takes.
            let Some((chunk, next)) = timeout(PROGRESS_TIMEOUT, results.next_chunk())
                .await
                .map_err(|_| {
                    GatewayError::Upstream("Anthropic batch results stalled".to_owned())
                })??
            else {
                return Ok(());
            };
            results = next;
            if !chunk.is_empty() && Instant::now() >= renew_at {
                self.ledger.renew_reconciliation(lease).await?;
                renew_at = Instant::now() + RENEWAL_INTERVAL;
            }
        }
    }
}
