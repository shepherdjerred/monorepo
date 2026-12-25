use super::{PROVIDER, Reports};
use crate::types::GatewayError;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use sqlx::QueryBuilder;
use sqlx::types::Json;

/// What `toolkit` on a workstation reports about its LLM proxy setup.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Heartbeat {
    pub(crate) host: String,
    toolkit_version: String,
    proxy_enabled: bool,
    ca_not_after: Option<DateTime<Utc>>,
    installed_clis: Vec<String>,
}

impl Heartbeat {
    pub(crate) fn check(&self) -> Result<(), GatewayError> {
        let texts = [&self.host, &self.toolkit_version];
        let too_long = |text: &String| text.trim().is_empty() || text.len() > 200;
        if texts.into_iter().any(too_long)
            || self.installed_clis.len() > 50
            || self.installed_clis.iter().any(too_long)
        {
            return Err(GatewayError::BadRequest(
                "host, toolkit_version and each of at most 50 installed_clis must be 1 to 200 \
                 bytes long"
                    .to_owned(),
            ));
        }
        Ok(())
    }
}

impl Reports {
    pub(crate) async fn record_heartbeat(&self, beat: Heartbeat) -> Result<(), GatewayError> {
        sqlx::query(
            "INSERT INTO fleet_hosts (host, toolkit_version, proxy_enabled, ca_not_after, \
             installed_clis) VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (host) DO UPDATE SET toolkit_version = EXCLUDED.toolkit_version, \
               proxy_enabled = EXCLUDED.proxy_enabled, ca_not_after = EXCLUDED.ca_not_after, \
               installed_clis = EXCLUDED.installed_clis, last_seen_at = NOW()",
        )
        .bind(beat.host.trim())
        .bind(beat.toolkit_version)
        .bind(beat.proxy_enabled)
        .bind(beat.ca_not_after)
        .bind(Json(beat.installed_clis))
        .execute(&self.requests)
        .await
        .map_err(|err| GatewayError::Storage(format!("record_heartbeat: {err}")))?;
        Ok(())
    }

    /// Hosts that sent a heartbeat or subscription traffic, and when each harness was last seen.
    pub(crate) async fn fleet(&self, since: DateTime<Utc>) -> Result<Vec<Value>, GatewayError> {
        let mut builder = QueryBuilder::new(format!(
            "WITH harness AS ( \
               SELECT host, caller, {PROVIDER} AS provider, MAX(created_at) AS last_seen_at, \
                      COUNT(*)::BIGINT AS request_count \
               FROM counted_spend WHERE billing_mode = 'subscription' AND created_at >= "
        ));
        builder.push_bind(since);
        builder.push(
            " GROUP BY 1, 2, 3 \
             ), seen AS ( \
               SELECT host, jsonb_agg(to_jsonb(harness) - 'host' ORDER BY caller, provider) \
                 AS harnesses \
               FROM harness GROUP BY host \
             ) \
             SELECT to_jsonb(report) FROM ( \
               SELECT host, \
                 CASE WHEN fleet_hosts.last_seen_at IS NULL THEN NULL \
                      ELSE to_jsonb(fleet_hosts) - 'host' END AS heartbeat, \
                 COALESCE(harnesses, '[]'::jsonb) AS harnesses \
               FROM fleet_hosts FULL JOIN seen USING (host) ORDER BY host \
             ) AS report",
        );
        self.json_rows("fleet", builder).await
    }
}
