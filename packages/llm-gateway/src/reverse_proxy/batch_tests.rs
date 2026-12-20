use super::tests::{RecordingTelemetry, load_test_catalog, test_config};
use super::*;
use crate::auth::generate_virtual_key;
use crate::types::CreateVirtualKeyInput;
use axum::routing::post;
use tokio::net::TcpListener;

#[tokio::test]
async fn postgres_batch_proxy_reconciles_without_a_result_download()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::admin::{AdminState, router as admin_router};
    use crate::anthropic_batch::test_store::postgres_batch_test_store;
    use axum::routing::get;

    let store = Arc::new(postgres_batch_test_store().await?);
    let provider_id = format!("msgbatch_{}", Uuid::new_v4().simple());
    let metadata = json!({"id": provider_id, "ended_at": Utc::now()});
    let create_metadata = metadata.clone();
    let expected_results = concat!(
        "{\"custom_id\":\"canceled\",\"result\":{\"type\":\"canceled\"}}\n",
        "{\"custom_id\":\"charged\",\"result\":{\"type\":\"succeeded\",\"message\":{\"model\":\"claude-haiku-4-5-20251001\",\"usage\":{\"input_tokens\":100,\"output_tokens\":80}}}}\n"
    );
    let upstream =
        Router::new()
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
                get(move || async move {
                    ([("content-type", "application/x-ndjson")], expected_results)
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
    let proxy = Arc::new(
        ReverseProxyState::new(
            config.clone(),
            store.clone(),
            Arc::new(PolicyEngine::new(store.clone())),
            catalog.clone(),
            Arc::new(RecordingTelemetry::default()),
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
    let reconcile = client
        .post(format!("{base}/internal/v1/anthropic-batches/reconcile"))
        .bearer_auth("local-test-reconcile-credential")
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    assert!(
        reconcile["completed"]
            .as_u64()
            .is_some_and(|count| count > 0)
    );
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
