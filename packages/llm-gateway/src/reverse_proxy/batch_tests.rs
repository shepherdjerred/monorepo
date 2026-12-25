use super::tests::{RecordingTelemetry, load_test_catalog, test_config};
use super::*;
use crate::auth::generate_virtual_key;
use crate::types::CreateVirtualKeyInput;
use axum::body::Bytes;
use axum::routing::post;
use futures_util::StreamExt;
use serde_json::Value;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::net::TcpListener;

#[tokio::test]
async fn postgres_batch_proxy_reconciles_a_long_result_stream_after_http_acknowledgement()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::admin::{AdminState, router as admin_router};
    use crate::anthropic_batch::test_store::postgres_batch_test_store;
    use axum::routing::get;

    const FIRST_LINE: &str = "{\"custom_id\":\"canceled\",\"result\":{\"type\":\"canceled\"}}\n";
    const CHARGE_PREFIX: &str = "{\"custom_id\":\"charged\",\"result\":{\"type\":\"succeeded\",";
    const CHARGE_SUFFIX: &str = "\"message\":{\"model\":\"claude-haiku-4-5-20251001\",\"usage\":{\"input_tokens\":100,\"output_tokens\":80}}}}\n";
    let store = Arc::new(postgres_batch_test_store().await?);
    let provider_id = format!("msgbatch_{}", Uuid::new_v4().simple());
    let metadata = json!({"id": provider_id, "ended_at": Utc::now()});
    let create_metadata = metadata.clone();
    let expected_results = [FIRST_LINE, CHARGE_PREFIX, CHARGE_SUFFIX].concat();
    let replay = expected_results.clone();
    let downloads = Arc::new(AtomicUsize::new(0));
    let upstream_downloads = downloads.clone();
    let upstream = Router::new()
        .route(
            "/v1/messages/batches",
            post(move || async move { axum::Json(create_metadata) }),
        )
        .route(
            "/v1/messages/batches/{id}",
            get(move || async move { axum::Json(metadata) }),
        )
        .route(
            "/v1/messages/batches/{id}/results",
            get(move || {
                let body = if upstream_downloads.fetch_add(1, Ordering::Relaxed) == 0 {
                    // Each chunk arrives before the read idle timeout. The
                    // billed line arrives after the old 75-second attempt limit.
                    let chunks = futures_util::stream::iter([
                        (Duration::ZERO, FIRST_LINE),
                        (Duration::from_secs(40), CHARGE_PREFIX),
                        (Duration::from_secs(40), CHARGE_SUFFIX),
                    ])
                    .then(|(delay, chunk)| async move {
                        tokio::time::sleep(delay).await;
                        Ok::<_, std::convert::Infallible>(Bytes::from_static(chunk.as_bytes()))
                    });
                    Body::from_stream(chunks)
                } else {
                    Body::from(replay.clone())
                };
                async move { ([("content-type", "application/x-ndjson")], body) }
            }),
        );
    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let mut config = test_config("http://127.0.0.1:9".to_owned());
    config.upstream_urls.anthropic = format!("http://{}", upstream_listener.local_addr()?);
    config.batch_reconcile_token = Some("local-test-reconcile-credential".to_owned());
    tokio::spawn(async move {
        let _ = axum::serve(upstream_listener, upstream).await;
    });
    let config = Arc::new(config);
    let catalog = Arc::new(load_test_catalog()?);
    let telemetry = Arc::new(RecordingTelemetry::default());
    let proxy = Arc::new(
        ReverseProxyState::new(
            config.clone(),
            store.clone(),
            Arc::new(PolicyEngine::new(store.clone())),
            catalog.clone(),
            telemetry.clone(),
        )?
        .with_anthropic_batch_pool(store.pool().clone())?,
    );
    let app = router(proxy.clone()).merge(admin_router(Arc::new(
        AdminState::new(config, store.clone(), store.clone(), catalog)
            .with_anthropic_batch_proxy(&proxy),
    )));
    let gateway = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", gateway.local_addr()?);
    tokio::spawn(async move {
        let _ = axum::serve(gateway, app).await;
    });

    let mut keys = Vec::new();
    for _ in 0..2 {
        let (plaintext, prefix, hash) = generate_virtual_key();
        let key = store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: Uuid::new_v4().to_string(),
                    workload: "batch-proxy-test".to_owned(),
                    owner: "test".to_owned(),
                    allowed_providers: vec!["anthropic".to_owned()],
                    allowed_models: vec!["claude-haiku-4-5".to_owned()],
                    rpm_limit: None,
                    tpm_limit: None,
                    expires_at: None,
                    ..Default::default()
                },
                prefix,
                hash,
            )
            .await?;
        keys.push((plaintext, key.id));
    }
    let client = reqwest::Client::new();
    let path = format!("{base}/anthropic/v1/messages/batches");
    let requests: Vec<_> = ["charged", "canceled"].into_iter().map(|id| json!({
        "custom_id":id,
        "params":{"model":"claude-haiku-4-5","max_tokens":512, "messages":[{"role":"user","content":"Example"}]},
    })).collect();
    client
        .post(&path)
        .bearer_auth(&keys[0].0)
        .header("anthropic-version", "2023-06-01")
        .header("x-llm-caller", "batch-submitter")
        .json(&json!({"requests":requests}))
        .send()
        .await?
        .error_for_status()?;
    let refused = client
        .post(&path)
        .bearer_auth(&keys[0].0)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({"requests":[{
            "custom_id":"other-model",
            "params":{"model":"claude-sonnet-4-6","max_tokens":1,"messages":[]},
        }]}))
        .send()
        .await?;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    let reasons: Vec<_> = telemetry
        .rejections
        .lock()
        .await
        .iter()
        .map(|(_, _, reason)| reason.as_str())
        .collect();
    assert_eq!(reasons, ["model_denied"]);
    let results = format!("{path}/{provider_id}/results");
    let denied = client
        .get(&results)
        .bearer_auth(&keys[1].0)
        .header("x-llm-caller", "batch-submitter")
        .send()
        .await?;
    assert_eq!(denied.status(), StatusCode::NOT_FOUND);
    let list = client.get(&path).bearer_auth(&keys[0].0).send().await?;
    assert_eq!(list.status(), StatusCode::FORBIDDEN);
    let dispatch = || {
        client
            .post(format!("{base}/internal/v1/anthropic-batches/reconcile"))
            .bearer_auth("local-test-reconcile-credential")
            .timeout(Duration::from_secs(5))
            .send()
    };
    let response = dispatch().await?;
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let reconcile = response.json::<Value>().await?;
    assert_eq!(reconcile["started"], 1);
    assert_eq!(reconcile["active"], 1);
    let repeated = dispatch().await?;
    assert_eq!(repeated.status(), StatusCode::OK);
    assert_eq!(repeated.json::<Value>().await?["started"], 0);

    tokio::time::timeout(Duration::from_secs(115), async {
        loop {
            let settled: bool = sqlx::query_scalar(
                "SELECT settled_at IS NOT NULL FROM anthropic_batches WHERE provider_batch_id = $1",
            )
            .bind(&provider_id)
            .fetch_one(store.pool())
            .await?;
            if settled {
                return Ok::<_, sqlx::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await??;
    assert_eq!(downloads.load(Ordering::Relaxed), 1);
    for _ in 0..2 {
        let downloaded = client
            .get(&results)
            .bearer_auth(&keys[0].0)
            .header("x-llm-caller", "result-reader")
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        assert_eq!(downloaded, expected_results);
    }
    let billed = sqlx::query_as::<_, (String, String)>(
        "SELECT caller, model FROM spend_events WHERE virtual_key_id = $1",
    )
    .bind(keys[0].1)
    .fetch_all(store.pool())
    .await?;
    assert_eq!(
        billed,
        [(
            "batch-submitter".to_owned(),
            "claude-haiku-4-5-20251001".to_owned()
        )]
    );
    store.set_virtual_key_enabled(keys[0].1, false).await?;
    let disabled = client.get(&results).bearer_auth(&keys[0].0).send().await?;
    assert_eq!(disabled.status(), StatusCode::FORBIDDEN);
    Ok(())
}

#[tokio::test]
async fn postgres_a_batch_warns_of_soft_limits_and_a_refused_one_gives_its_estimate_back()
-> Result<(), Box<dyn std::error::Error>> {
    use super::rejections::BUDGET_WARNING_HEADER;
    use crate::anthropic_batch::test_store::postgres_batch_test_store;
    use crate::types::BudgetPeriod;

    let store = Arc::new(postgres_batch_test_store().await?);
    let created = json!({"id": format!("msgbatch_{}", Uuid::new_v4().simple())});
    let upstream = Router::new().route(
        "/v1/messages/batches",
        post(move || async move { axum::Json(created) }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let mut config = test_config("http://127.0.0.1:9".to_owned());
    config.upstream_urls.anthropic = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move { axum::serve(listener, upstream).await });
    let telemetry = Arc::new(RecordingTelemetry::default());
    let state = ReverseProxyState::new(
        Arc::new(config),
        store.clone(),
        Arc::new(PolicyEngine::new(store.clone())),
        Arc::new(load_test_catalog()?),
        telemetry.clone(),
    )?
    .with_anthropic_batch_pool(store.pool().clone())?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!(
        "http://{}/anthropic/v1/messages/batches",
        listener.local_addr()?
    );
    tokio::spawn(async move { axum::serve(listener, router(Arc::new(state))).await });

    let (plaintext, prefix, hash) = generate_virtual_key();
    let input = CreateVirtualKeyInput {
        name: Uuid::new_v4().to_string(),
        workload: "batch-proxy-test".to_owned(),
        owner: "test".to_owned(),
        // Room for one batch of 1,000 tokens each minute.
        tpm_limit: Some(1_500),
        ..Default::default()
    };
    let key = store.create_virtual_key(input, prefix, hash).await?;
    let submit = async || {
        reqwest::Client::new()
            .post(&url)
            .bearer_auth(&plaintext)
            .header("anthropic-version", "2023-06-01")
            .json(&json!({"requests": [{"custom_id": "a", "params": {
                "model": "claude-haiku-4-5", "max_tokens": 1_000,
                "messages": [{"role": "user", "content": "hi"}]
            }}]}))
            .send()
            .await
    };
    let daily = BudgetPeriod::Daily;
    store.upsert_budget(key.id, daily, None, 0.000_001).await?;
    for _ in 0..3 {
        assert_eq!(submit().await?.status(), StatusCode::TOO_MANY_REQUESTS);
    }
    let reasons: Vec<_> = {
        let rejections = telemetry.rejections.lock().await;
        rejections.iter().map(|(_, _, why)| why.as_str()).collect()
    };
    assert_eq!(reasons, ["budget_daily"; 3], "never the token limit");

    store.upsert_budget(key.id, daily, Some(0.0), 100.0).await?;
    let warned = submit().await?;
    assert_eq!(warned.status(), StatusCode::OK);
    let warning = warned.headers().get(BUDGET_WARNING_HEADER);
    assert!(warning.is_some_and(|limits| limits.as_bytes().ends_with(b":daily")));
    // It was sent, so its tokens count.
    assert_eq!(submit().await?.status(), StatusCode::TOO_MANY_REQUESTS);
    // Reconciliation would find it, and the tests share a database.
    sqlx::query("DELETE FROM anthropic_batches WHERE virtual_key_id = $1")
        .bind(key.id)
        .execute(store.pool())
        .await?;
    Ok(())
}
