use super::MAX_RESULT_LINE_BYTES;
use super::upstream::upstream_error;
use crate::anthropic_batch::ledger::{BatchLedger, OwnedBatch};
use crate::anthropic_batch::results::{BatchDecodeError, BatchItemResult, BatchResultsDecoder};
use crate::catalog::ModelCatalog;
use crate::types::GatewayError;
use axum::body::Bytes;
use chrono::{DateTime, Utc};
use futures_util::{Stream, TryStreamExt};
use std::collections::HashMap;
use std::pin::Pin;
use std::sync::Arc;

pub(super) struct BatchTransfer {
    decoder: BatchResultsDecoder,
    remaining: HashMap<String, Option<String>>,
}

pub(super) struct TransferItem {
    pub(super) result: BatchItemResult,
    pub(super) needs_settlement: bool,
}

impl BatchTransfer {
    pub(super) fn new(remaining: HashMap<String, Option<String>>) -> Self {
        Self {
            decoder: BatchResultsDecoder::new(MAX_RESULT_LINE_BYTES),
            remaining,
        }
    }

    pub(super) fn read(&mut self, bytes: &mut &[u8]) -> Result<Option<TransferItem>, GatewayError> {
        self.decoder
            .read(bytes)
            .map_err(decode_error)?
            .map(|item| accept_result(&mut self.remaining, item))
            .transpose()
    }

    pub(super) fn finish(mut self) -> Result<Option<TransferItem>, GatewayError> {
        let last = self
            .decoder
            .finish()
            .map_err(decode_error)?
            .map(|item| accept_result(&mut self.remaining, item))
            .transpose()?;
        if !self.remaining.is_empty() {
            return Err(GatewayError::Upstream(
                "Anthropic batch results ended with missing items in this transfer".to_owned(),
            ));
        }
        Ok(last)
    }
}

fn accept_result(
    remaining: &mut HashMap<String, Option<String>>,
    result: BatchItemResult,
) -> Result<TransferItem, GatewayError> {
    let needs_settlement = match remaining.remove(&result.custom_id) {
        Some(None) => true,
        Some(Some(outcome)) if outcome == result.outcome.as_str() => false,
        Some(Some(_)) => {
            return Err(GatewayError::Upstream(
                "Anthropic batch item changed terminal outcome".to_owned(),
            ));
        }
        None => {
            return Err(GatewayError::Upstream(
                "Anthropic returned a duplicate or unregistered batch item".to_owned(),
            ));
        }
    };
    Ok(TransferItem {
        result,
        needs_settlement,
    })
}

fn decode_error(error: BatchDecodeError) -> GatewayError {
    GatewayError::Upstream(error.to_string())
}

pub(super) struct SettlingResults {
    upstream: Pin<Box<dyn Stream<Item = Result<Bytes, reqwest::Error>> + Send>>,
    transfer: Option<BatchTransfer>,
    ledger: BatchLedger,
    catalog: Arc<ModelCatalog>,
    batch: OwnedBatch,
    ended_at: DateTime<Utc>,
}

impl SettlingResults {
    pub(super) async fn new(
        response: reqwest::Response,
        ledger: BatchLedger,
        catalog: Arc<ModelCatalog>,
        batch: OwnedBatch,
        ended_at: DateTime<Utc>,
    ) -> Result<Self, GatewayError> {
        let expected = ledger.result_snapshot(batch.id).await?;
        Ok(Self {
            upstream: Box::pin(response.bytes_stream()),
            transfer: Some(BatchTransfer::new(expected)),
            ledger,
            catalog,
            batch,
            ended_at,
        })
    }

    async fn settle(&mut self, item: TransferItem) -> Result<(), GatewayError> {
        if item.needs_settlement {
            self.ledger
                .settle_result(&self.batch, item.result, &self.catalog, self.ended_at)
                .await?;
        }
        Ok(())
    }

    pub(super) async fn next_chunk(mut self) -> Result<Option<(Bytes, Self)>, GatewayError> {
        let Some(chunk) = self.upstream.try_next().await.map_err(upstream_error)? else {
            let transfer = self.transfer.take().ok_or_else(missing_transfer)?;
            if let Some(item) = transfer.finish()? {
                self.settle(item).await?;
            }
            self.ledger.complete(self.batch.id, self.ended_at).await?;
            return Ok(None);
        };
        let mut remaining = chunk.as_ref();
        while !remaining.is_empty() {
            let transfer = self.transfer.as_mut().ok_or_else(missing_transfer)?;
            if let Some(item) = transfer.read(&mut remaining)? {
                self.settle(item).await?;
            }
        }
        Ok(Some((chunk, self)))
    }
}

fn missing_transfer() -> GatewayError {
    GatewayError::Internal("missing Anthropic batch results transfer".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_transfer_must_include_already_settled_items() -> Result<(), GatewayError> {
        let mut transfer = BatchTransfer::new(HashMap::from([
            ("first".to_owned(), Some("expired".to_owned())),
            ("second".to_owned(), None),
        ]));
        let mut line =
            b"{\"custom_id\":\"second\",\"result\":{\"type\":\"canceled\"}}\n".as_slice();
        assert!(
            transfer
                .read(&mut line)?
                .is_some_and(|item| item.needs_settlement)
        );
        assert!(transfer.finish().is_err());
        Ok(())
    }

    #[test]
    fn a_replay_skips_database_settlement_and_rejects_duplicate_lines() -> Result<(), GatewayError>
    {
        let mut transfer = BatchTransfer::new(HashMap::from([(
            "first".to_owned(),
            Some("expired".to_owned()),
        )]));
        let mut line = b"{\"custom_id\":\"first\",\"result\":{\"type\":\"expired\"}}\n".as_slice();
        assert!(
            transfer
                .read(&mut line)?
                .is_some_and(|item| !item.needs_settlement)
        );
        let mut duplicate =
            b"{\"custom_id\":\"first\",\"result\":{\"type\":\"expired\"}}\n".as_slice();
        assert!(transfer.read(&mut duplicate).is_err());
        Ok(())
    }
}
