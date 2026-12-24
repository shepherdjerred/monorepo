use crate::types::{GatewayError, VirtualKeyRecord};
use sqlx::Row;
use sqlx::postgres::PgRow;
use sqlx::types::Json;

pub(super) fn row_to_virtual_key(row: &PgRow) -> Result<VirtualKeyRecord, GatewayError> {
    let allowed_providers: Json<Vec<String>> = row
        .try_get("allowed_providers")
        .map_err(|err| GatewayError::Storage(format!("decode allowed_providers: {err}")))?;
    let allowed_models: Json<Vec<String>> = row
        .try_get("allowed_models")
        .map_err(|err| GatewayError::Storage(format!("decode allowed_models: {err}")))?;

    Ok(VirtualKeyRecord {
        id: row
            .try_get("id")
            .map_err(|err| GatewayError::Storage(format!("decode id: {err}")))?,
        name: row
            .try_get("name")
            .map_err(|err| GatewayError::Storage(format!("decode name: {err}")))?,
        key_prefix: row
            .try_get("key_prefix")
            .map_err(|err| GatewayError::Storage(format!("decode key_prefix: {err}")))?,
        key_hash: row
            .try_get("key_hash")
            .map_err(|err| GatewayError::Storage(format!("decode key_hash: {err}")))?,
        workload: row
            .try_get("workload")
            .map_err(|err| GatewayError::Storage(format!("decode workload: {err}")))?,
        owner: row
            .try_get("owner")
            .map_err(|err| GatewayError::Storage(format!("decode owner: {err}")))?,
        allowed_providers: allowed_providers.0,
        allowed_models: allowed_models.0,
        rpm_limit: row
            .try_get("rpm_limit")
            .map_err(|err| GatewayError::Storage(format!("decode rpm_limit: {err}")))?,
        tpm_limit: row
            .try_get("tpm_limit")
            .map_err(|err| GatewayError::Storage(format!("decode tpm_limit: {err}")))?,
        enabled: row
            .try_get("enabled")
            .map_err(|err| GatewayError::Storage(format!("decode enabled: {err}")))?,
        created_at: row
            .try_get("created_at")
            .map_err(|err| GatewayError::Storage(format!("decode created_at: {err}")))?,
        revoked_at: row
            .try_get("revoked_at")
            .map_err(|err| GatewayError::Storage(format!("decode revoked_at: {err}")))?,
        expires_at: row
            .try_get("expires_at")
            .map_err(|err| GatewayError::Storage(format!("decode expires_at: {err}")))?,
    })
}
