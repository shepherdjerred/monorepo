use super::results::BatchTransfer;
use super::upstream::upstream_error;
use super::{BatchProxy, valid_provider_id};
use crate::anthropic_batch::ledger::UnresolvedBatch;
use crate::types::GatewayError;
use futures_util::TryStreamExt;
use serde::Deserialize;
use std::time::Duration;
use uuid::Uuid;

#[derive(Deserialize)]
pub(crate) struct BatchRecoveryRequest {
    expected_virtual_key_id: Uuid,
    evidence: String,
    #[serde(flatten)]
    action: BatchRecoveryAction,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum BatchRecoveryAction {
    Attach { provider_batch_id: String },
    Release,
}

impl BatchProxy {
    pub(crate) async fn list_unresolved(&self) -> Result<Vec<UnresolvedBatch>, GatewayError> {
        self.ledger.list_unresolved().await
    }

    pub(crate) async fn recover(
        &self,
        id: Uuid,
        request: BatchRecoveryRequest,
    ) -> Result<(), GatewayError> {
        let owner = request.expected_virtual_key_id;
        let evidence = request.evidence.trim();
        if evidence.is_empty() || evidence.len() > 500 {
            return Err(GatewayError::BadRequest(
                "batch recovery requires an evidence reference of at most 500 bytes".to_owned(),
            ));
        }
        match request.action {
            BatchRecoveryAction::Attach { provider_batch_id } => {
                self.attach_verified(id, owner, &provider_batch_id, evidence)
                    .await
            }
            BatchRecoveryAction::Release => self.ledger.recover_release(id, owner, evidence).await,
        }
    }

    async fn attach_verified(
        &self,
        id: Uuid,
        owner: Uuid,
        provider_id: &str,
        evidence: &str,
    ) -> Result<(), GatewayError> {
        if !valid_provider_id(provider_id) {
            return Err(GatewayError::BadRequest(
                "invalid Anthropic batch ID".to_owned(),
            ));
        }
        let (batch, reserved_at) = self.ledger.recovery_target(id, owner, provider_id).await?;
        let metadata = self.get_metadata(&batch).await?;
        if !metadata.status.is_success() {
            return Err(GatewayError::BadRequest(
                "provider batch not available in the configured Anthropic workspace".to_owned(),
            ));
        }
        let metadata = metadata.batch()?;
        if metadata.ended_at.is_none()
            || metadata.created_at.is_none_or(|created_at| {
                (created_at - reserved_at).num_seconds().unsigned_abs() > 300
            })
        {
            return Err(GatewayError::BadRequest(
                "provider batch must be complete and match the reservation's creation window"
                    .to_owned(),
            ));
        }
        let verify = async {
            let response = self.open_results(&batch).await?;
            if !response.status().is_success() {
                return Err(GatewayError::Upstream(
                    "provider results are unavailable for batch recovery".to_owned(),
                ));
            }
            let mut incoming = response.bytes_stream();
            let mut transfer = BatchTransfer::new(self.ledger.result_snapshot(id).await?);
            while let Some(chunk) = incoming.try_next().await.map_err(upstream_error)? {
                let mut remaining = chunk.as_ref();
                while !remaining.is_empty() {
                    let _ = transfer.read(&mut remaining)?;
                }
            }
            let _ = transfer.finish()?;
            Ok(())
        };
        tokio::time::timeout(Duration::from_secs(360), verify)
            .await
            .map_err(|_| {
                GatewayError::Upstream("provider results verification timed out".to_owned())
            })??;
        self.ledger
            .recover_attachment(id, owner, provider_id, evidence)
            .await
    }
}
