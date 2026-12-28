use super::*;
use crate::db::MemoryStore;
use crate::types::{BudgetPolicy, KillSwitch, ProviderPriority, SpendSummaryRow, TraceArchiveRow};
use std::path::PathBuf;
use tokio::net::TcpListener;
use tower::ServiceExt;

pub(crate) fn test_admin_config() -> GatewayConfig {
    let mut config = GatewayConfig::test_default("super-secret-admin", "llm-gateway-admin-test");
    config.batch_reconcile_token = Some("test-batch-reconcile".to_owned());
    config.billing_ingest_token = Some("test-billing-ingest".to_owned());
    config.fleet_heartbeat_token = Some("test-fleet-heartbeat".to_owned());
    config
}

pub(crate) fn test_catalog() -> Result<Arc<ModelCatalog>, GatewayError> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
    Ok(Arc::new(ModelCatalog::from_file(&path)?))
}

#[tokio::test]
async fn health_ready_and_admin_crud_endpoints() -> Result<(), Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let state = Arc::new(AdminState::new(
        Arc::new(test_admin_config()),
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

    let health = client.get(format!("{base}/healthz")).send().await?;
    assert_eq!(health.status(), StatusCode::OK);
    let ready = client.get(format!("{base}/readyz")).send().await?;
    assert_eq!(ready.status(), StatusCode::OK);
    let ca_missing = client.get(format!("{base}/ca.pem")).send().await?;
    assert_eq!(ca_missing.status(), StatusCode::NOT_FOUND);

    // Unauthorized without bearer token
    let unauth = client.get(format!("{base}/admin/v1/keys")).send().await?;
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // Create key
    let created_resp = client
        .post(format!("{base}/admin/v1/keys"))
        .bearer_auth("super-secret-admin")
        .json(&json!({
            "name": "admin-created",
            "workload": "cli",
            "owner": "jerred",
            "allowed_providers": ["openai"],
            "allowed_models": ["gpt-5"],
            "rpm_limit": 30,
            "tpm_limit": 10000
        }))
        .send()
        .await?;
    assert_eq!(created_resp.status(), StatusCode::CREATED);
    let created: CreateVirtualKeyResponse = created_resp.json().await?;
    assert!(created.plaintext_key.starts_with("gw_"));

    // Toggle key off
    let toggle_resp = client
        .post(format!("{base}/admin/v1/keys/{}/toggle", created.key.id))
        .bearer_auth("super-secret-admin")
        .json(&json!({ "enabled": false }))
        .send()
        .await?;
    assert_eq!(toggle_resp.status(), StatusCode::OK);

    // Upsert budget
    let budget_resp = client
        .post(format!("{base}/admin/v1/budgets"))
        .bearer_auth("super-secret-admin")
        .json(&json!({
            "virtual_key_id": created.key.id,
            "period": "daily",
            "soft_limit_usd": 1.0,
            "hard_limit_usd": 5.0
        }))
        .send()
        .await?;
    assert_eq!(budget_resp.status(), StatusCode::OK);

    let shared = format!("{base}/admin/v1/shared-budgets");
    for (body, expected) in [
        (
            json!({"period": "daily", "hard_limit_usd": 50.0}),
            StatusCode::OK,
        ),
        (
            json!({"period": "daily", "hard_limit_usd": -1.0}),
            StatusCode::BAD_REQUEST,
        ),
        // A misspelt field must not turn a provider's budget into one for all providers.
        (
            json!({"providr": "openai", "period": "daily", "hard_limit_usd": 5.0}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
    ] {
        let resp = client
            .put(&shared)
            .bearer_auth("super-secret-admin")
            .json(&body)
            .send()
            .await?;
        assert_eq!(resp.status(), expected, "{body}");
    }
    let budgets: serde_json::Value = client
        .get(&shared)
        .bearer_auth("super-secret-admin")
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(budgets.as_array().map(Vec::len), Some(1));
    assert_eq!(budgets[0]["provider"], serde_json::Value::Null);
    assert_eq!(budgets[0]["hard_limit_usd"], 50.0);
    let budget: BudgetPolicy = budget_resp.json().await?;
    assert_eq!(budget.period, BudgetPeriod::Daily);

    // Upsert & delete alias
    let alias_resp = client
        .post(format!("{base}/admin/v1/aliases"))
        .bearer_auth("super-secret-admin")
        .json(&json!({
            "alias": "smart",
            "target_provider": "anthropic",
            "target_model": "claude-sonnet-4-5"
        }))
        .send()
        .await?;
    assert_eq!(alias_resp.status(), StatusCode::OK);
    check_fallback_chain_editing(&client, &format!("{base}/admin/v1/aliases")).await?;

    let del_resp = client
        .delete(format!("{base}/admin/v1/aliases/smart"))
        .bearer_auth("super-secret-admin")
        .send()
        .await?;
    assert_eq!(del_resp.status(), StatusCode::OK);

    // Kill switch
    let ks_resp = client
        .post(format!("{base}/admin/v1/kill-switches"))
        .bearer_auth("super-secret-admin")
        .json(&json!({
            "scope": "provider",
            "target": "groq",
            "reason": "outage",
            "active": true
        }))
        .send()
        .await?;
    assert_eq!(ks_resp.status(), StatusCode::OK);
    let ks: KillSwitch = ks_resp.json().await?;
    assert!(ks.active);

    // Priorities, quotas, traces, spend
    let prio_resp = client
        .post(format!("{base}/admin/v1/priorities"))
        .bearer_auth("super-secret-admin")
        .json(&json!({ "provider": "anthropic", "priority": 1 }))
        .send()
        .await?;
    assert_eq!(prio_resp.status(), StatusCode::OK);
    let prios: Vec<ProviderPriority> = client
        .get(format!("{base}/admin/v1/priorities"))
        .bearer_auth("super-secret-admin")
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(prios.len(), 1);

    let traces: Vec<TraceArchiveRow> = client
        .get(format!("{base}/admin/v1/traces"))
        .bearer_auth("super-secret-admin")
        .send()
        .await?
        .json()
        .await?;
    assert!(traces.is_empty());

    let spend: Vec<SpendSummaryRow> = client
        .get(format!("{base}/admin/v1/spend"))
        .bearer_auth("super-secret-admin")
        .send()
        .await?
        .json()
        .await?;
    assert!(spend.is_empty());

    Ok(())
}

#[tokio::test]
async fn ca_pem_endpoint_serves_configured_certificate() -> Result<(), Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let sample_pem = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n";
    let state = Arc::new(
        AdminState::new(
            Arc::new(test_admin_config()),
            store.clone(),
            store,
            test_catalog()?,
        )
        .with_ca_cert_pem(sample_pem.to_owned()),
    );
    let app = router(state);

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let resp = reqwest::Client::new()
        .get(format!("http://{addr}/ca.pem"))
        .send()
        .await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.text().await?, sample_pem);
    Ok(())
}

#[tokio::test]
async fn grok_usage_body_records_the_weekly_plan() -> Result<(), Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let state = Arc::new(AdminState::new(
        Arc::new(test_admin_config()),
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
    let posted = client
        .post(format!("{base}/admin/v1/quotas"))
        .bearer_auth("super-secret-admin")
        .json(&json!({
            "status": "ok",
            "plan": "Premium",
            "period": "weekly",
            "usedPercent": 29.28,
            "resetsAt": "2026-12-25T04:43:42Z",
            "partialFailure": null
        }))
        .send()
        .await?;
    assert_eq!(posted.status(), StatusCode::OK);

    let quotas: Vec<QuotaSnapshot> = client
        .get(format!("{base}/admin/v1/quotas"))
        .bearer_auth("super-secret-admin")
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(quotas.len(), 1);
    assert_eq!(quotas[0].provider, Provider::Xai.into());
    assert_eq!(quotas[0].plan_tier.as_deref(), Some("Premium"));
    assert_eq!(quotas[0].source_cli, "grok-usage");
    assert_eq!(quotas[0].windows.len(), 1);
    assert_eq!(quotas[0].windows[0].window_id, "weekly");
    assert!((quotas[0].windows[0].used_percent - 29.28).abs() < 0.000_001);
    assert_eq!(
        quotas[0].windows[0].resets_at.map(|t| t.to_rfc3339()),
        Some("2026-12-25T04:43:42+00:00".to_owned())
    );
    Ok(())
}

#[tokio::test]
async fn service_credentials_grant_only_their_own_route() -> Result<(), Box<dyn std::error::Error>>
{
    let store = Arc::new(MemoryStore::new());
    let state = Arc::new(AdminState::new(
        Arc::new(test_admin_config()),
        store.clone(),
        store,
        test_catalog()?,
    ));
    let app = router(state);
    let scoped = "/internal/v1/anthropic-batches/reconcile";
    let bills = "/internal/v1/billing/reconcile";
    let balances = "/internal/v1/billing/balance-snapshots";
    let backfill = "/internal/v1/spend/backfill";
    let beats = "/internal/v1/fleet/heartbeat";
    let own = "test-fleet-heartbeat";
    let refused = StatusCode::UNAUTHORIZED;
    let past_token = StatusCode::UNSUPPORTED_MEDIA_TYPE;
    let cases = [
        (
            "GET",
            "/admin/v1/keys",
            "test-batch-reconcile",
            StatusCode::UNAUTHORIZED,
        ),
        (
            "POST",
            scoped,
            "super-secret-admin",
            StatusCode::UNAUTHORIZED,
        ),
        (
            "POST",
            scoped,
            "test-batch-reconcile",
            StatusCode::INTERNAL_SERVER_ERROR,
        ),
        ("POST", bills, "super-secret-admin", refused),
        ("POST", bills, "test-batch-reconcile", refused),
        ("GET", balances, "super-secret-admin", refused),
        ("GET", balances, "test-batch-reconcile", refused),
        (
            "GET",
            balances,
            "test-billing-ingest",
            StatusCode::INTERNAL_SERVER_ERROR,
        ),
        ("POST", backfill, "test-billing-ingest", refused),
        ("GET", "/admin/v1/keys", "test-billing-ingest", refused),
        ("POST", beats, "super-secret-admin", refused),
        ("POST", beats, "test-batch-reconcile", refused),
        ("POST", beats, "test-billing-ingest", refused),
        ("POST", scoped, own, refused),
        ("POST", bills, own, refused),
        ("POST", backfill, own, refused),
        // The admin API lost its own heartbeat route.
        (
            "POST",
            "/admin/v1/fleet/heartbeat",
            "super-secret-admin",
            StatusCode::NOT_FOUND,
        ),
        // Past the token, an empty body is the next thing wrong.
        ("POST", beats, own, past_token),
        ("POST", bills, "test-billing-ingest", past_token),
        ("POST", backfill, "test-batch-reconcile", past_token),
    ];
    assert_bearer_statuses(&app, &cases).await
}

pub(super) async fn assert_bearer_statuses(
    app: &axum::Router,
    cases: &[(&str, &str, &str, StatusCode)],
) -> Result<(), Box<dyn std::error::Error>> {
    for &(verb, url, token, expected) in cases {
        let request = axum::http::Request::builder()
            .method(verb)
            .uri(url)
            .header("authorization", format!("Bearer {token}"))
            .body(axum::body::Body::empty())?;
        let response = app.clone().oneshot(request).await?;
        assert_eq!(response.status(), expected, "{verb} {url} {token}");
    }
    Ok(())
}

async fn check_fallback_chain_editing(
    client: &reqwest::Client,
    url: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let put = async |extra: serde_json::Value| -> Result<_, Box<dyn std::error::Error>> {
        let mut body = json!({
            "alias": "smart", "target_provider": "anthropic", "target_model": "claude-sonnet-5-6"
        });
        if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
            body.extend(extra.clone());
        }
        let request = client.put(url).bearer_auth("super-secret-admin");
        let resp = request.json(&body).send().await?;
        Ok((resp.status(), resp.json::<serde_json::Value>().await?))
    };
    let chain = json!([{"provider": "openai", "model": "gpt-6-luna"}]);
    let (status, saved) = put(json!({"fallback_chain": chain, "retry_on_statuses": [503]})).await?;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["fallback_chain"], chain);
    // A client that does not know these fields leaves them as they are.
    let (_, saved) = put(json!({})).await?;
    assert_eq!(saved["fallback_chain"], chain);
    assert_eq!(saved["retry_on_statuses"], json!([503]));
    for refused in [
        json!({"retry_on_statuses": [504]}),
        json!({"fallback_chain": [{"provider": "openai", "model": " "}]}),
        json!({"fallback_chain": [{"provider": "moonshot", "model": "kimi"}]}),
        json!({"fallback_chain": vec![chain[0].clone(); 6]}),
        json!({"fallback_provider": "openai"}),
        json!({"fallback_model": "gpt-6-luna"}),
        json!({"fallback_provider": "openai", "fallback_model": " "}),
    ] {
        let (status, _) = put(refused.clone()).await?;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
    }
    Ok(())
}
