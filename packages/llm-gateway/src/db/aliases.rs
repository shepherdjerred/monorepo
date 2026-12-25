use crate::types::{FallbackTarget, GatewayError, ModelAlias, RecordedProvider};
use sqlx::Row;
use sqlx::postgres::PgRow;
use sqlx::types::Json;

pub(super) const ALIAS_COLUMNS: &str = "alias, target_provider, target_model, fallback_provider, \
     fallback_model, fallback_chain, retry_on_statuses, enabled, updated_at";

pub(super) fn row_to_alias(row: &PgRow) -> Result<ModelAlias, GatewayError> {
    let target_provider_raw: String = row
        .try_get("target_provider")
        .map_err(|err| GatewayError::Storage(format!("decode target_provider: {err}")))?;
    let fallback_provider_raw: Option<String> = row
        .try_get("fallback_provider")
        .map_err(|err| GatewayError::Storage(format!("decode fallback_provider: {err}")))?;

    Ok(ModelAlias {
        alias: row
            .try_get("alias")
            .map_err(|err| GatewayError::Storage(format!("decode alias: {err}")))?,
        target_provider: RecordedProvider::parse(&target_provider_raw)?,
        target_model: row
            .try_get("target_model")
            .map_err(|err| GatewayError::Storage(format!("decode target_model: {err}")))?,
        fallback_provider: fallback_provider_raw
            .as_deref()
            .map(RecordedProvider::parse)
            .transpose()?,
        fallback_model: row
            .try_get("fallback_model")
            .map_err(|err| GatewayError::Storage(format!("decode fallback_model: {err}")))?,
        fallback_chain: row
            .try_get::<Json<Vec<FallbackTarget>>, _>("fallback_chain")
            .map_err(|err| GatewayError::Storage(format!("decode fallback_chain: {err}")))?
            .0,
        retry_on_statuses: row
            .try_get::<Json<Vec<u16>>, _>("retry_on_statuses")
            .map_err(|err| GatewayError::Storage(format!("decode retry_on_statuses: {err}")))?
            .0,
        enabled: row
            .try_get("enabled")
            .map_err(|err| GatewayError::Storage(format!("decode enabled: {err}")))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|err| GatewayError::Storage(format!("decode updated_at: {err}")))?,
    })
}
