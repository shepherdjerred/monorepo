use super::tests::{test_admin_config, test_catalog};
use super::write_tests::{Admin, TestResult};
use super::*;
use crate::anthropic_batch::test_store::IsolatedSchema;
use serde_json::Value;

async fn postgres_admin_state() -> TestResult<(IsolatedSchema, sqlx::PgPool, AdminState)> {
    let schema = IsolatedSchema::create().await?;
    let store = Arc::new(schema.replica().await?);
    let pool = store.pool().clone();
    let state = AdminState::new(
        Arc::new(test_admin_config()),
        store.clone(),
        store,
        test_catalog()?,
    )
    .with_postgres(pool.clone());
    Ok((schema, pool, state))
}

/// Every report fails without the reports' connections, and nothing else does.
#[tokio::test]
async fn postgres_reports_use_their_own_connections_and_nothing_else_does() -> TestResult {
    let (schema, pool, state) = postgres_admin_state().await?;
    let reports = state.reports.as_ref().ok_or("no reports")?;
    reports.pool().close().await;
    let admin = Admin::over(state);

    for path in [
        "/keys",
        "/traces",
        "/sessions",
        "/facets",
        "/budgets/totals-check",
        "/catalog",
        "/fleet/parity",
        "/finance/summary",
        "/finance/daily",
        "/finance/balance-snapshots",
        "/spend",
        "/spend?group_by=total",
        "/spend/daily",
        "/spend/daily?group_by=model",
        "/usage/sessions",
    ] {
        let (status, _) = admin.send("GET", path, Value::Null).await?;
        assert_eq!(status, 500, "{path}");
    }
    for path in ["/traces/t", "/sessions/s/turns"] {
        let (status, _) = admin.send("GET", path, Value::Null).await?;
        assert_eq!(status, 404, "{path}");
    }
    for path in [
        "/budgets",
        "/shared-budgets",
        "/aliases",
        "/kill-switches",
        "/connect-passthrough",
        "/quotas",
        "/priorities",
        "/finance/plans",
        "/finance/grants",
    ] {
        let (status, _) = admin.send("GET", path, Value::Null).await?;
        assert_eq!(status, 200, "{path}");
    }
    let beat = json!({
        "host": "h", "toolkit_version": "1", "proxy_enabled": true, "installed_clis": []
    });
    let url = "/internal/v1/fleet/heartbeat";
    let (status, _, _) = admin
        .request("POST", url, "test-fleet-heartbeat", beat)
        .await?;
    assert!((200..300).contains(&status), "{status}");
    pool.close().await;
    Ok(schema.drop().await?)
}

#[tokio::test]
async fn postgres_a_trace_says_when_it_has_more_spans_than_returned() -> TestResult {
    let (schema, pool, state) = postgres_admin_state().await?;
    let admin = Admin::over(state);
    for (trace, spans, truncated) in [("full", 1000, None), ("long", 1001, Some("true"))] {
        sqlx::query(
            "INSERT INTO trace_archive_index (trace_id, span_id, billing_mode, provider, model, \
             caller, host, archive_bucket, archive_key, sha256, compressed_bytes, \
             uncompressed_bytes, started_at) \
             SELECT $1, lpad(n::text, 4, '0'), 'api', 'openai', 'm', 'c', 'h', 'b', 'k', 'x', 1, \
                    1, now() + n * INTERVAL '1 second' FROM generate_series(1, $2) n",
        )
        .bind(trace)
        .bind(spans)
        .execute(&pool)
        .await?;
        let path = format!("/traces/{trace}");
        let (status, headers, body) = admin.exchange("GET", &path, Value::Null).await?;
        assert_eq!(status, 200);
        let marker = headers.get("x-truncated").map(|value| value.to_str());
        assert_eq!(marker.transpose()?, truncated, "{trace}");
        assert_eq!(body.as_array().map(Vec::len), Some(1000));
        assert_eq!(body[999]["span_id"], "1000");
    }
    pool.close().await;
    Ok(schema.drop().await?)
}
