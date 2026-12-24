//! [`PassthroughStore`] for the PostgreSQL and in-memory stores.

use crate::db::{MemoryStore, PostgresStore, map_sqlx_err};
use crate::types::GatewayError;
use crate::types::passthrough::{ConnectPassthrough, PassthroughStore};
use async_trait::async_trait;
use chrono::{DateTime, Utc};

type Row = (String, String, DateTime<Utc>);

fn passthrough((host, reason, created_at): Row) -> ConnectPassthrough {
    ConnectPassthrough {
        host,
        reason,
        created_at,
    }
}

fn found(found: bool, host: &str) -> Result<(), GatewayError> {
    if found {
        Ok(())
    } else {
        Err(GatewayError::NotFound(format!(
            "{host} is not passed through"
        )))
    }
}

#[async_trait]
impl PassthroughStore for PostgresStore {
    async fn list_passthroughs(&self) -> Result<Vec<ConnectPassthrough>, GatewayError> {
        let rows = sqlx::query_as::<_, Row>(
            "SELECT host, reason, created_at FROM connect_passthrough_hosts ORDER BY host",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|err| map_sqlx_err("list_passthroughs", err))?;
        Ok(rows.into_iter().map(passthrough).collect())
    }

    async fn set_passthrough(
        &self,
        host: String,
        reason: String,
    ) -> Result<ConnectPassthrough, GatewayError> {
        let db_error = |err| map_sqlx_err("set_passthrough", err);
        let mut tx = self.policy_change().await?;
        let row = sqlx::query_as::<_, Row>(
            "INSERT INTO connect_passthrough_hosts (host, reason) VALUES ($1, $2) \
             ON CONFLICT (host) DO UPDATE SET reason = EXCLUDED.reason \
             RETURNING host, reason, created_at",
        )
        .bind(host)
        .bind(reason)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(passthrough(row))
    }

    async fn delete_passthrough(&self, host: &str) -> Result<(), GatewayError> {
        let db_error = |err| map_sqlx_err("delete_passthrough", err);
        let mut tx = self.policy_change().await?;
        let result = sqlx::query("DELETE FROM connect_passthrough_hosts WHERE host = $1")
            .bind(host)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        found(result.rows_affected() > 0, host)?;
        tx.commit().await.map_err(db_error)
    }
}

#[async_trait]
impl PassthroughStore for MemoryStore {
    async fn list_passthroughs(&self) -> Result<Vec<ConnectPassthrough>, GatewayError> {
        let state = self.state.read().await;
        let mut hosts: Vec<_> = state.passthroughs.values().cloned().collect();
        hosts.sort_by(|a, b| a.host.cmp(&b.host));
        Ok(hosts)
    }

    async fn set_passthrough(
        &self,
        host: String,
        reason: String,
    ) -> Result<ConnectPassthrough, GatewayError> {
        let mut state = self.state.write().await;
        let entry = state
            .passthroughs
            .entry(host.clone())
            .or_insert_with(|| passthrough((host, String::new(), Utc::now())));
        entry.reason = reason;
        Ok(entry.clone())
    }

    async fn delete_passthrough(&self, host: &str) -> Result<(), GatewayError> {
        let removed = self.state.write().await.passthroughs.remove(host);
        found(removed.is_some(), host)
    }
}
