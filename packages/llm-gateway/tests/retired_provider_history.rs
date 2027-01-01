use llm_gateway::auth::generate_virtual_key;
use llm_gateway::db::MemoryStore;
use llm_gateway::types::{
    BillingMode, CreateVirtualKeyInput, GatewayStore, ModelAlias, Provider, QuotaSnapshot,
    QuotaWindow, RecordedProvider, TraceArchiveRow,
};
use serde_json::json;
use std::sync::Arc;

mod common;

#[tokio::test]
async fn retired_provider_history_remains_readable_while_writes_and_routes_fail()
-> Result<(), Box<dyn std::error::Error>> {
    let catalog = common::load_repo_catalog()?;
    let store = Arc::new(MemoryStore::new());
    let (plaintext_key, key_prefix, key_hash) = generate_virtual_key();
    store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "e2e-retired".to_owned(),
                workload: "hermes".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec!["fast".to_owned(), "retired".to_owned()],
                rpm_limit: Some(100),
                tpm_limit: None,
                expires_at: None,
                ..Default::default()
            },
            key_prefix,
            key_hash,
        )
        .await?;

    let moonshot = RecordedProvider::parse("kimi")?;
    store
        .upsert_alias(ModelAlias {
            alias: "fast".to_owned(),
            target_provider: Provider::Openai.into(),
            target_model: "gpt-6-luna".to_owned(),
            fallback_provider: Some(moonshot),
            fallback_model: Some("kimi-k3.1-pro".to_owned()),
            fallback_chain: Vec::new(),
            retry_on_statuses: Vec::new(),
            enabled: true,
            updated_at: chrono::Utc::now(),
        })
        .await?;
    store
        .upsert_alias(ModelAlias {
            alias: "retired".to_owned(),
            target_provider: moonshot,
            target_model: "kimi-k3.1-pro".to_owned(),
            fallback_provider: None,
            fallback_model: None,
            fallback_chain: Vec::new(),
            retry_on_statuses: Vec::new(),
            enabled: true,
            updated_at: chrono::Utc::now(),
        })
        .await?;

    let config = common::build_test_config(None)?;
    let gw = common::spawn_gateway(config, store.clone(), catalog, true, false).await?;
    let gw_addr = gw.addr;
    let telemetry = gw.telemetry;

    let client = reqwest::Client::new();
    let retired = client
        .post(format!("http://{gw_addr}/openai/v1/responses"))
        .bearer_auth(&plaintext_key)
        .json(&json!({ "model": "retired", "input": "hello" }))
        .send()
        .await?;
    assert_eq!(retired.status(), reqwest::StatusCode::BAD_REQUEST);
    assert!(
        retired
            .text()
            .await?
            .contains("targets retired provider 'moonshot'")
    );

    let aliases: Vec<ModelAlias> = client
        .get(format!("http://{gw_addr}/admin/v1/aliases"))
        .bearer_auth("test-admin-secret")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(
        aliases
            .iter()
            .any(|alias| alias.alias == "retired" && alias.target_provider == moonshot)
    );
    assert!(
        aliases
            .iter()
            .any(|alias| alias.alias == "fast" && alias.fallback_provider == Some(moonshot))
    );

    store
        .record_trace_archive(TraceArchiveRow {
            trace_id: "legacy-trace".to_owned(),
            span_id: "legacy-span".to_owned(),
            parent_span_id: None,
            billing_mode: BillingMode::Subscription,
            provider: moonshot,
            model: "kimi-k3.1-pro".to_owned(),
            caller: "kimi".to_owned(),
            host: "test-host".to_owned(),
            session_id: None,
            launch_id: None,
            hc_terminal: None,
            agent_key: None,
            subject_kind: None,
            subject_id: None,
            archive_bucket: "llm-archive".to_owned(),
            archive_key: "llm-archive/v1/legacy.json.gz".to_owned(),
            sha256: "ab".repeat(32),
            compressed_bytes: 128,
            uncompressed_bytes: 512,
            input_tokens: 100,
            output_tokens: 50,
            cost_usd: 0.01,
            cost_basis: None,
            cost_basis_model: None,
            status_code: 200,
            started_at: chrono::Utc::now(),
        })
        .await?;

    let retired_traces: Vec<TraceArchiveRow> = client
        .get(format!("http://{gw_addr}/admin/v1/traces?provider=kimi"))
        .bearer_auth("test-admin-secret")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(retired_traces.len(), 1);
    assert_eq!(retired_traces[0].provider, moonshot);

    let retired_quota = QuotaSnapshot {
        provider: moonshot,
        account_key: "historical-account".to_owned(),
        source_cli: "kimi".to_owned(),
        host: "test-host".to_owned(),
        plan_tier: None,
        credits_balance: None,
        windows: vec![QuotaWindow {
            window_id: "5h".to_owned(),
            window_label: "5 hours".to_owned(),
            window_kind: "rolling".to_owned(),
            used_percent: 22.0,
            resets_at: None,
        }],
        captured_at: chrono::Utc::now(),
    };
    let update = client
        .post(format!("http://{gw_addr}/admin/v1/quotas"))
        .bearer_auth("test-admin-secret")
        .json(&retired_quota)
        .send()
        .await?;
    assert_eq!(update.status(), reqwest::StatusCode::BAD_REQUEST);
    assert!(
        update
            .text()
            .await?
            .contains("quota updates are disabled for retired provider")
    );
    store.upsert_quota_snapshot(retired_quota).await?;
    let quotas: Vec<QuotaSnapshot> = client
        .get(format!("http://{gw_addr}/admin/v1/quotas"))
        .bearer_auth("test-admin-secret")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(quotas.len(), 1);
    assert_eq!(quotas[0].provider, moonshot);

    telemetry.finish(std::time::Duration::ZERO).await;
    Ok(())
}
