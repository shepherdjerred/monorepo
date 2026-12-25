//! Admin read routes over spend: `/spend` and `/spend/daily`.

use crate::admin::AdminState;
use crate::admin::reports::{ReportParams, grouped_spend};
use crate::reverse_proxy::error_response;
use crate::types::GatewayError;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{Duration, Utc};
use std::sync::Arc;

/// Default lookback for `GET /admin/v1/spend/daily`.
const DAILY_SPEND_DEFAULT_DAYS: i64 = 30;

pub(crate) async fn summarize_spend(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<ReportParams>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    if let Some(group_by) = params.group_by {
        return grouped_spend(&state, params, &pairs, group_by, false).await;
    }
    let since = params
        .since
        .unwrap_or_else(|| Utc::now() - Duration::hours(24));
    match state.report_store.summarize_spend(since).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(crate) async fn daily_spend(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<ReportParams>,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Response {
    if let Some(group_by) = params.group_by {
        return grouped_spend(&state, params, &pairs, group_by, true).await;
    }
    let until = params.until.unwrap_or_else(Utc::now);
    let since = params
        .since
        .unwrap_or_else(|| until - Duration::days(DAILY_SPEND_DEFAULT_DAYS));
    if since >= until {
        return error_response(&GatewayError::BadRequest(
            "since must be earlier than until".to_owned(),
        ));
    }
    match state.report_ledger.daily_spend(since, until).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::admin::router;
    use crate::admin::tests::{test_admin_config, test_catalog};
    use crate::db::MemoryStore;
    use crate::types::{
        BillingMode, DailySpendRow, GatewayStore, NormalizedUsage, Provider, SpendEventDetails,
        SpendEventRecord,
    };
    use chrono::DateTime;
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
            provider: provider.into(),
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
            launch_id: None,
            hc_terminal: None,
            agent_key: None,
            session_id: None,
            trace_id: None,
            details: SpendEventDetails::default(),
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
}
