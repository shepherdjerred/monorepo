use super::map_sqlx_err;
use crate::types::{FallbackTarget, GatewayError, KeepSaved, ModelAlias, RecordedProvider};
use sqlx::postgres::PgRow;
use sqlx::types::Json;
use sqlx::{AssertSqlSafe, PgConnection, Row};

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

/// Create or change an alias. The database reads the fields to keep under the row's lock.
pub(super) async fn save(
    db: &mut PgConnection,
    alias: ModelAlias,
    keep: KeepSaved,
) -> Result<ModelAlias, GatewayError> {
    let row = sqlx::query(AssertSqlSafe(format!(
        "INSERT INTO model_aliases ({ALIAS_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) \
         ON CONFLICT (alias) DO UPDATE \
         SET target_provider = EXCLUDED.target_provider, \
             target_model = EXCLUDED.target_model, \
             fallback_provider = EXCLUDED.fallback_provider, \
             fallback_model = EXCLUDED.fallback_model, \
             fallback_chain = CASE WHEN $10 THEN model_aliases.fallback_chain \
                 ELSE EXCLUDED.fallback_chain END, \
             retry_on_statuses = CASE WHEN $11 THEN model_aliases.retry_on_statuses \
                 ELSE EXCLUDED.retry_on_statuses END, \
             enabled = EXCLUDED.enabled, \
             updated_at = EXCLUDED.updated_at \
         RETURNING {ALIAS_COLUMNS}"
    )))
    .bind(alias.alias)
    .bind(alias.target_provider.as_str())
    .bind(alias.target_model)
    .bind(alias.fallback_provider.map(|p| p.as_str().to_owned()))
    .bind(alias.fallback_model)
    .bind(Json(alias.fallback_chain))
    .bind(Json(alias.retry_on_statuses))
    .bind(alias.enabled)
    .bind(alias.updated_at)
    .bind(keep.fallback_chain)
    .bind(keep.retry_on_statuses)
    .fetch_one(db)
    .await
    .map_err(|err| map_sqlx_err("update_alias", err))?;
    row_to_alias(&row)
}
