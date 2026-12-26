//! The gateway's connections to PostgreSQL.

use crate::types::GatewayError;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::time::Duration;

/// Every gateway process has a pool of its own, and a stopping one can stay for minutes next
/// to its successors. Together they have to fit into the 100 connections that the server
/// allows, so unused ones are closed early.
pub(super) const IDLE_LIMIT: Duration = Duration::from_secs(60);

pub(super) async fn connect(database_url: &str) -> Result<PgPool, GatewayError> {
    PgPoolOptions::new()
        .max_connections(16)
        .idle_timeout(IDLE_LIMIT)
        .connect(database_url)
        .await
        .map_err(|err| GatewayError::Storage(format!("postgres connect failed: {err}")))
}
