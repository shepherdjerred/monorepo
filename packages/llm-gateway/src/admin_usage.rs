use crate::admin::AdminState;
use crate::db_usage::{DEFAULT_SESSION_USAGE_LIMIT, MAX_SESSION_USAGE_LIMIT, SessionUsageQuery};
use crate::reverse_proxy::error_response;
use crate::types::{
    BillingMode, CostBasis, GatewayError, RecordedProvider, TraceCursor, TraceQuery,
};
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use std::sync::Arc;

const NEXT_CURSOR_HEADER: &str = "x-next-cursor";

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SessionUsageQueryParams {
    pub launch_ids: Option<String>,
    pub agent_keys: Option<String>,
    pub session_ids: Option<String>,
    pub host: Option<String>,
    pub since: Option<DateTime<Utc>>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TraceQueryParams {
    pub limit: Option<i64>,
    pub provider: Option<String>,
    pub billing_mode: Option<String>,
    pub caller: Option<String>,
    pub session_id: Option<String>,
    pub launch_id: Option<String>,
    pub agent_key: Option<String>,
    pub host: Option<String>,
    pub since: Option<DateTime<Utc>>,
    /// Exclusive.
    pub until: Option<DateTime<Utc>>,
    pub model: Option<String>,
    pub cost_basis: Option<CostBasis>,
    pub unpriced_only: Option<bool>,
    pub status_min: Option<i32>,
    pub status_max: Option<i32>,
    /// The `x-next-cursor` header of the previous page.
    pub cursor: Option<String>,
}

impl TraceQueryParams {
    pub(crate) fn into_query(self) -> Result<TraceQuery, GatewayError> {
        let provider = self.provider.as_deref().map(RecordedProvider::parse);
        let billing_mode = self.billing_mode.as_deref().map(parse_billing_mode_param);
        let cursor = self.cursor.as_deref().map(TraceCursor::parse);
        Ok(TraceQuery {
            limit: self.limit,
            provider: provider.transpose()?,
            billing_mode: billing_mode.transpose()?,
            caller: non_empty_param(self.caller),
            model: non_empty_param(self.model),
            session_id: non_empty_param(self.session_id),
            launch_id: non_empty_param(self.launch_id),
            agent_key: non_empty_param(self.agent_key),
            host: non_empty_param(self.host),
            cost_basis: self.cost_basis,
            unpriced_only: self.unpriced_only.unwrap_or(false),
            status_min: self.status_min,
            status_max: self.status_max,
            since: self.since,
            until: self.until,
            after: cursor.transpose()?,
        })
    }
}

pub(crate) async fn summarize_session_usage(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<SessionUsageQueryParams>,
) -> Response {
    let since = params
        .since
        .unwrap_or_else(|| Utc::now() - Duration::hours(24));
    let limit = params
        .limit
        .unwrap_or(DEFAULT_SESSION_USAGE_LIMIT)
        .clamp(1, MAX_SESSION_USAGE_LIMIT);

    let query = SessionUsageQuery {
        launch_ids: parse_csv_param(params.launch_ids.as_deref()),
        agent_keys: parse_csv_param(params.agent_keys.as_deref()),
        session_ids: parse_csv_param(params.session_ids.as_deref()),
        host: non_empty_param(params.host),
        since,
        limit,
    };

    match state.store.summarize_session_usage(query).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(crate) async fn query_traces(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<TraceQueryParams>,
) -> Response {
    let query = match params.into_query() {
        Ok(query) => query,
        Err(err) => return error_response(&err),
    };
    let limit = query.limit.unwrap_or(100).clamp(1, 1000);
    let rows = match state.store.query_traces(query).await {
        Ok(rows) => rows,
        Err(err) => return error_response(&err),
    };
    // A full page may have more behind it. The body stays the array it always was.
    let next = rows
        .last()
        .filter(|_| i64::try_from(rows.len()).is_ok_and(|len| len == limit))
        .and_then(|row| TraceCursor::of(row).encode().parse().ok());
    let mut response = (StatusCode::OK, Json(rows)).into_response();
    if let Some(cursor) = next {
        response.headers_mut().insert(NEXT_CURSOR_HEADER, cursor);
    }
    response
}

fn parse_csv_param(raw: Option<&str>) -> Vec<String> {
    raw.map(|s| {
        s.split(',')
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToOwned::to_owned)
            .collect()
    })
    .unwrap_or_default()
}

fn non_empty_param(raw: Option<String>) -> Option<String> {
    raw.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    })
}

fn parse_billing_mode_param(raw: &str) -> Result<BillingMode, GatewayError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "api" => Ok(BillingMode::Api),
        "subscription" => Ok(BillingMode::Subscription),
        other => Err(GatewayError::BadRequest(format!(
            "invalid billing_mode '{other}'"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use crate::admin::tests::test_catalog;
    use crate::admin::{AdminState, router};
    use crate::config::GatewayConfig;
    use crate::db::MemoryStore;
    use crate::db_usage::SessionUsageSummary;
    use crate::types::{
        BillingMode, GatewayStore, NormalizedUsage, Provider, SpendEventDetails, SpendEventRecord,
        TraceArchiveRow,
    };
    use axum::http::StatusCode;
    use chrono::{Duration, Utc};
    use std::sync::Arc;
    use tokio::net::TcpListener;
    use uuid::Uuid;

    fn test_config() -> GatewayConfig {
        GatewayConfig::test_default("usage-admin-secret", "llm-gateway-usage-test")
    }

    #[tokio::test]
    async fn usage_sessions_and_filtered_traces_routes_enforce_auth_and_filters()
    -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        let now = Utc::now();

        store
            .record_spend(SpendEventRecord {
                id: Uuid::new_v4(),
                virtual_key_id: None,
                caller: "antigravity".to_owned(),
                host: "macbook".to_owned(),
                billing_mode: BillingMode::Subscription,
                provider: Provider::Google.into(),
                model: "gemini-4-neon-high".to_owned(),
                usage: NormalizedUsage {
                    input_tokens: 812_400,
                    cached_input_tokens: 640_100,
                    output_tokens: 31_200,
                    reasoning_tokens: 18_400,
                    ..Default::default()
                },
                cost_usd: 2.41,
                cost_basis: None,
                status_code: 200,
                duration_ms: 950,
                created_at: now - Duration::minutes(2),
                launch_id: Some("lid-agy-1".to_owned()),
                hc_terminal: Some("t16w".to_owned()),
                agent_key: Some("antigravity:abc".to_owned()),
                session_id: Some("sess-agy-1".to_owned()),
                trace_id: Some("0123456789abcdef0123456789abcdef".to_owned()),
                details: SpendEventDetails::default(),
            })
            .await?;

        store
            .record_trace_archive(TraceArchiveRow {
                trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
                span_id: "0123456789abcdef".to_owned(),
                parent_span_id: None,
                billing_mode: BillingMode::Subscription,
                provider: Provider::Google.into(),
                model: "gemini-4-neon-high".to_owned(),
                caller: "antigravity".to_owned(),
                host: "macbook".to_owned(),
                session_id: Some("sess-agy-1".to_owned()),
                launch_id: Some("lid-agy-1".to_owned()),
                hc_terminal: Some("t16w".to_owned()),
                agent_key: Some("antigravity:abc".to_owned()),
                subject_kind: None,
                subject_id: None,
                archive_bucket: "llm-archive".to_owned(),
                archive_key: "llm-archive/v1/2026/12/20/t/s.json.gz".to_owned(),
                sha256: "deadbeef".to_owned(),
                compressed_bytes: 512,
                uncompressed_bytes: 2048,
                input_tokens: 812_400,
                output_tokens: 31_200,
                cost_usd: 2.41,
                cost_basis: None,
                cost_basis_model: None,
                status_code: 200,
                started_at: now - Duration::minutes(2),
            })
            .await?;

        let state = Arc::new(AdminState::new(
            Arc::new(test_config()),
            store.clone(),
            store,
            test_catalog()?,
        ));
        let app = router(state);
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://{addr}");

        let unauth = client
            .get(format!("{base}/admin/v1/usage/sessions"))
            .send()
            .await?;
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        let resp = client
            .get(format!(
                "{base}/admin/v1/usage/sessions?launch_ids=lid-agy-1,other&host=macbook&limit=50"
            ))
            .bearer_auth("usage-admin-secret")
            .send()
            .await?;
        assert_eq!(resp.status(), StatusCode::OK);
        let summaries: Vec<SessionUsageSummary> = resp.json().await?;
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0].launch_id.as_deref(), Some("lid-agy-1"));
        assert_eq!(summaries[0].agent_key.as_deref(), Some("antigravity:abc"));
        assert_eq!(summaries[0].hc_terminal.as_deref(), Some("t16w"));
        assert_eq!(summaries[0].latest_model, "gemini-4-neon-high");
        assert_eq!(summaries[0].input_tokens, 812_400);
        assert_eq!(summaries[0].cached_input_tokens, 640_100);
        assert_eq!(summaries[0].output_tokens, 31_200);
        assert_eq!(summaries[0].reasoning_tokens, 18_400);
        assert!((summaries[0].cost_usd - 2.41).abs() < 1e-9);

        let since_q =
            (now - Duration::minutes(10)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let traces_resp = client
            .get(format!(
                "{base}/admin/v1/traces?launch_id=lid-agy-1&agent_key=antigravity%3Aabc&host=macbook&since={since_q}"
            ))
            .bearer_auth("usage-admin-secret")
            .send()
            .await?;
        assert_eq!(traces_resp.status(), StatusCode::OK);
        let traces: Vec<TraceArchiveRow> = traces_resp.json().await?;
        assert_eq!(traces.len(), 1);
        assert_eq!(traces[0].launch_id.as_deref(), Some("lid-agy-1"));
        assert_eq!(traces[0].hc_terminal.as_deref(), Some("t16w"));
        assert_eq!(traces[0].agent_key.as_deref(), Some("antigravity:abc"));

        Ok(())
    }
}
