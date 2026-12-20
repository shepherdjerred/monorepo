//! Admin read and import routes over spend and the trace index: `/traces`, `/traces/import`,
//! `/spend`, and `/spend/daily`.

use crate::admin::AdminState;
use crate::reverse_proxy::error_response;
use crate::trace_import::{TraceImportRequest, TraceImportResponse, prepare_import};
use crate::types::{BillingMode, GatewayError, Provider, TraceQuery};
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Clone, Deserialize)]
pub struct TraceQueryParams {
    pub limit: Option<i64>,
    pub provider: Option<String>,
    pub billing_mode: Option<String>,
    pub caller: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SpendQueryParams {
    pub since: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DailySpendQueryParams {
    /// Inclusive RFC 3339 start; defaults to 30 days before `until`.
    pub since: Option<DateTime<Utc>>,
    /// Exclusive RFC 3339 end; defaults to now.
    pub until: Option<DateTime<Utc>>,
}

/// Default lookback for `GET /admin/v1/spend/daily`.
const DAILY_SPEND_DEFAULT_DAYS: i64 = 30;
/// Legacy import bodies hold up to 500 rows; allow well above the ~1 KiB each needs.
pub(crate) const TRACE_IMPORT_BODY_LIMIT_BYTES: usize = 8 * 1024 * 1024;

pub(crate) async fn query_traces(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<TraceQueryParams>,
) -> Response {
    let provider = match params.provider.as_deref().map(Provider::parse).transpose() {
        Ok(p) => p,
        Err(err) => return error_response(&err),
    };
    let billing_mode = match params
        .billing_mode
        .as_deref()
        .map(parse_billing_mode_param)
        .transpose()
    {
        Ok(m) => m,
        Err(err) => return error_response(&err),
    };

    let query = TraceQuery {
        limit: params.limit,
        provider,
        billing_mode,
        caller: params.caller,
        session_id: params.session_id,
    };

    match state.store.query_traces(query).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(crate) async fn summarize_spend(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<SpendQueryParams>,
) -> Response {
    let since = params
        .since
        .unwrap_or_else(|| Utc::now() - Duration::hours(24));
    match state.store.summarize_spend(since).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(crate) async fn daily_spend(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<DailySpendQueryParams>,
) -> Response {
    let until = params.until.unwrap_or_else(Utc::now);
    let since = params
        .since
        .unwrap_or_else(|| until - Duration::days(DAILY_SPEND_DEFAULT_DAYS));
    if since >= until {
        return error_response(&GatewayError::BadRequest(
            "since must be earlier than until".to_owned(),
        ));
    }
    match state.ledger.daily_spend(since, until).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(crate) async fn import_traces(
    State(state): State<Arc<AdminState>>,
    Json(request): Json<TraceImportRequest>,
) -> Response {
    let received = request.rows.len() as u64;
    let prepared = match prepare_import(request, &state.catalog) {
        Ok(rows) => rows,
        Err(err) => return error_response(&err),
    };
    let unpriced_rows = prepared.iter().filter(|row| !row.priced).count() as u64;
    let pairs = prepared
        .into_iter()
        .map(|row| (row.trace, row.spend))
        .collect();
    match state.ledger.import_legacy_traces(pairs).await {
        Ok(outcome) => (
            StatusCode::OK,
            Json(TraceImportResponse {
                received,
                inserted_traces: outcome.inserted_traces,
                updated_traces: outcome.updated_traces,
                inserted_spend_events: outcome.inserted_spend_events,
                unpriced_rows,
            }),
        )
            .into_response(),
        Err(err) => error_response(&err),
    }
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
    use super::*;
    use crate::admin::router;
    use crate::admin::tests::{test_admin_config, test_catalog};
    use crate::db::MemoryStore;
    use crate::types::{
        DailySpendRow, GatewayStore, NormalizedUsage, SpendEventRecord, TraceQuery,
    };
    use serde_json::json;
    use tokio::net::TcpListener;
    use uuid::Uuid;

    async fn serve_admin(store: Arc<MemoryStore>) -> Result<String, Box<dyn std::error::Error>> {
        let state = Arc::new(AdminState::new(
            Arc::new(test_admin_config()),
            store.clone(),
            store,
            test_catalog()?,
        ));
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let app = router(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Ok(format!("http://{addr}"))
    }

    fn spend_event(
        provider: Provider,
        billing_mode: BillingMode,
        cost_usd: f64,
        created_at: &str,
    ) -> Result<SpendEventRecord, chrono::ParseError> {
        Ok(SpendEventRecord {
            id: Uuid::new_v4(),
            virtual_key_id: None,
            caller: "streambot".to_owned(),
            host: "torvalds".to_owned(),
            billing_mode,
            provider,
            model: "gpt-6-luna".to_owned(),
            usage: NormalizedUsage {
                input_tokens: 100,
                output_tokens: 10,
                ..NormalizedUsage::default()
            },
            cost_usd,
            cost_basis: None,
            status_code: 200,
            duration_ms: 5,
            created_at: DateTime::parse_from_rfc3339(created_at)?.with_timezone(&Utc),
        })
    }

    #[tokio::test]
    async fn daily_spend_rolls_up_by_utc_day_provider_and_billing_mode()
    -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        for event in [
            spend_event(
                Provider::Openai,
                BillingMode::Api,
                0.25,
                "2026-12-01T00:00:00Z",
            )?,
            spend_event(
                Provider::Openai,
                BillingMode::Api,
                0.5,
                "2026-12-01T23:59:59Z",
            )?,
            spend_event(
                Provider::Anthropic,
                BillingMode::Subscription,
                0.0,
                "2026-12-01T12:00:00Z",
            )?,
            spend_event(
                Provider::Openai,
                BillingMode::Api,
                1.0,
                "2026-12-02T00:00:00Z",
            )?,
            // Outside [since, until).
            spend_event(
                Provider::Openai,
                BillingMode::Api,
                9.0,
                "2026-11-30T23:59:59Z",
            )?,
            spend_event(
                Provider::Openai,
                BillingMode::Api,
                9.0,
                "2026-12-03T00:00:00Z",
            )?,
        ] {
            store.record_spend(event).await?;
        }
        let base = serve_admin(store).await?;
        let client = reqwest::Client::new();

        let rows: Vec<DailySpendRow> = client
            .get(format!(
                "{base}/admin/v1/spend/daily?since=2026-12-01T00:00:00Z&until=2026-12-03T00:00:00Z"
            ))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        println!("{}", serde_json::to_string_pretty(&rows)?);
        assert_eq!(
            rows,
            vec![
                DailySpendRow {
                    day: "2026-12-01".to_owned(),
                    provider: "anthropic".to_owned(),
                    billing_mode: "subscription".to_owned(),
                    cost_usd: 0.0,
                    input_tokens: 100,
                    output_tokens: 10,
                    request_count: 1,
                    unpriced_request_count: 1,
                },
                DailySpendRow {
                    day: "2026-12-01".to_owned(),
                    provider: "openai".to_owned(),
                    billing_mode: "api".to_owned(),
                    cost_usd: 0.75,
                    input_tokens: 200,
                    output_tokens: 20,
                    request_count: 2,
                    unpriced_request_count: 0,
                },
                DailySpendRow {
                    day: "2026-12-02".to_owned(),
                    provider: "openai".to_owned(),
                    billing_mode: "api".to_owned(),
                    cost_usd: 1.0,
                    input_tokens: 100,
                    output_tokens: 10,
                    request_count: 1,
                    unpriced_request_count: 0,
                },
            ]
        );

        let inverted = client
            .get(format!(
                "{base}/admin/v1/spend/daily?since=2026-12-03T00:00:00Z&until=2026-12-01T00:00:00Z"
            ))
            .bearer_auth("super-secret-admin")
            .send()
            .await?;
        assert_eq!(inverted.status(), StatusCode::BAD_REQUEST);

        let default_window: Vec<DailySpendRow> = client
            .get(format!("{base}/admin/v1/spend/daily"))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        // The default window is the 30 days before now.
        let earliest_day = (Utc::now() - Duration::days(30))
            .format("%Y-%m-%d")
            .to_string();
        assert!(default_window.iter().all(|row| row.day >= earliest_day));
        Ok(())
    }

    #[tokio::test]
    async fn trace_import_is_idempotent_and_feeds_the_daily_rollup()
    -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        let base = serve_admin(store.clone()).await?;
        let client = reqwest::Client::new();
        let body = json!({
            "archiveBucket": "llm-archive",
            "rows": [{
                "s3Key": "llm/temporal/openai/2026/10/05/0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331.json.gz",
                "traceId": "0af7651916cd43dd8448eb211c80319c",
                "spanId": "b7ad6b7169203331",
                "capturedAtMs": 1_791_200_000_000_i64,
                "service": "temporal",
                "provider": "openai",
                "callSite": "bot-clone.reply",
                "requestModel": "gpt-6-luna",
                "responseModel": "gpt-6-luna",
                "responseId": "resp_1",
                "finishReason": "stop",
                "inputTokens": 1000,
                "outputTokens": 500,
                "cacheReadTokens": 200,
                "cacheCreationTokens": 0,
                "hasToolIo": false,
                "bytesCompressed": 900,
                "bytesUncompressed": 4000,
                "sha256": "cd".repeat(32)
            }]
        });

        let first: TraceImportResponse = client
            .post(format!("{base}/admin/v1/traces/import"))
            .bearer_auth("super-secret-admin")
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        assert_eq!(
            first,
            TraceImportResponse {
                received: 1,
                inserted_traces: 1,
                updated_traces: 0,
                inserted_spend_events: 1,
                unpriced_rows: 0,
            }
        );

        let mut native = store
            .query_traces(TraceQuery::default())
            .await?
            .pop()
            .ok_or("first import missing from trace index")?;
        native.host = "native-gateway".to_owned();
        native.session_id = Some("native-session".to_owned());
        native.archive_key = "native/request-response.json.gz".to_owned();
        store.record_trace_archive(native).await?;

        let mut changed_replay = body.clone();
        changed_replay["rows"][0]["costUsd"] = json!(9.0);
        changed_replay["rows"][0]["s3Key"] = json!("legacy/replayed.json.gz");
        let second: TraceImportResponse = client
            .post(format!("{base}/admin/v1/traces/import"))
            .bearer_auth("super-secret-admin")
            .json(&changed_replay)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        assert_eq!(second.inserted_traces, 0);
        assert_eq!(second.updated_traces, 1);
        assert_eq!(second.inserted_spend_events, 0);

        let traces = store.query_traces(TraceQuery::default()).await?;
        assert_eq!(traces.len(), 1);
        assert_eq!(traces[0].caller, "temporal");
        assert_eq!(traces[0].host, "native-gateway");
        assert_eq!(traces[0].session_id.as_deref(), Some("native-session"));
        assert_eq!(traces[0].archive_key, "native/request-response.json.gz");
        assert!((traces[0].cost_usd - 0.000332).abs() < 1e-12);

        let rows: Vec<DailySpendRow> = client
            .get(format!(
                "{base}/admin/v1/spend/daily?since=2026-10-01T00:00:00Z&until=2026-10-31T00:00:00Z"
            ))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].day, "2026-10-05");
        assert_eq!(rows[0].request_count, 1);
        // 800 uncached * $0.10 + 200 cached * $0.01 + 500 output * $0.50, per 1M.
        assert!((rows[0].cost_usd - 0.000332).abs() < 1e-12);

        let unauthorized = client
            .post(format!("{base}/admin/v1/traces/import"))
            .json(&body)
            .send()
            .await?;
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        Ok(())
    }
}
