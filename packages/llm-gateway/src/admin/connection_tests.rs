use super::tests::{test_admin_config, test_catalog};
use super::write_tests::{Admin, TestResult};
use super::*;
use crate::anthropic_batch::test_store::IsolatedSchema;
use serde_json::Value;

/// Every report fails without the reports' connections, and nothing else does.
#[tokio::test]
async fn postgres_reports_use_their_own_connections_and_nothing_else_does() -> TestResult {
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
    let reports = state.reports.as_ref().ok_or("no reports")?;
    reports.pool().close().await;
    let admin = Admin::over(state);

    for path in [
        "/keys",
        "/traces",
        "/traces/t",
        "/sessions",
        "/sessions/s/turns",
        "/facets",
        "/budgets/totals-check",
        "/catalog",
        "/fleet/parity",
        "/finance/summary",
        "/finance/daily",
        "/spend",
        "/spend?group_by=total",
        "/spend/daily",
        "/spend/daily?group_by=model",
        "/usage/sessions",
    ] {
        let (status, _) = admin.send("GET", path, Value::Null).await?;
        assert_eq!(status, 500, "{path}");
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
    let (status, _) = admin.send("POST", "/fleet/heartbeat", beat).await?;
    assert!((200..300).contains(&status), "{status}");
    pool.close().await;
    Ok(schema.drop().await?)
}
