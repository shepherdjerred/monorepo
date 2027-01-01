use super::*;
use crate::types::{
    BillingMode, BudgetPeriod, CreateVirtualKeyInput, GatewayStore, ModelAlias, NormalizedUsage,
    Provider, QuotaSnapshot, QuotaWindow, SpendEventDetails, SpendEventRecord, TraceArchiveRow,
    TraceQuery,
};
use chrono::{DateTime, Utc};
use uuid::Uuid;

#[cfg(feature = "postgres-tests")]
mod admin_writes;
#[cfg(feature = "postgres-tests")]
mod fallback_chains;
#[cfg(feature = "postgres-tests")]
mod shared_limits;
#[cfg(feature = "postgres-tests")]
mod spend_details;
#[cfg(feature = "postgres-tests")]
mod spend_estimates;
#[cfg(feature = "postgres-tests")]
mod spend_totals;

fn sample_trace(started_at: DateTime<Utc>) -> TraceArchiveRow {
    TraceArchiveRow {
        trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
        span_id: "0123456789abcdef".to_owned(),
        parent_span_id: None,
        billing_mode: BillingMode::Api,
        provider: Provider::Openai.into(),
        model: "gpt-5".to_owned(),
        caller: "tester".to_owned(),
        host: "local".to_owned(),
        session_id: Some("sess-1".to_owned()),
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
        subject_kind: None,
        subject_id: None,
        archive_bucket: "llm-archive".to_owned(),
        archive_key: "traces/1.json.gz".to_owned(),
        sha256: "abc".to_owned(),
        compressed_bytes: 120,
        uncompressed_bytes: 400,
        input_tokens: 10,
        output_tokens: 20,
        cost_usd: 0.01,
        cost_basis: None,
        cost_basis_model: None,
        status_code: 200,
        started_at,
    }
}

#[tokio::test]
async fn memory_store_virtual_keys_budgets_spend_and_aliases() -> Result<(), GatewayError> {
    let store = MemoryStore::new();
    store.health_check().await?;

    let key = store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "ci-runner".to_owned(),
                workload: "ci".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned()],
                allowed_models: vec!["gpt-5".to_owned()],
                rpm_limit: Some(60),
                tpm_limit: Some(100_000),
                expires_at: None,
                ..Default::default()
            },
            "gw_deadbeef".to_owned(),
            "hash123".to_owned(),
        )
        .await?;

    let found = store.find_virtual_key_by_hash("hash123").await?;
    assert!(found.is_some());
    assert_eq!(found.as_ref().map(|k| k.name.as_str()), Some("ci-runner"));

    store.set_virtual_key_enabled(key.id, false).await?;
    let disabled = store.find_virtual_key_by_hash("hash123").await?;
    assert_eq!(disabled.as_ref().map(|k| k.enabled), Some(false));
    assert!(disabled.and_then(|k| k.revoked_at).is_some());

    let budget = store
        .upsert_budget(key.id, BudgetPeriod::Daily, Some(5.0), 10.0)
        .await?;
    assert!((budget.hard_limit_usd - 10.0).abs() < f64::EPSILON);

    let now = Utc::now();
    store
        .record_spend(SpendEventRecord {
            id: Uuid::new_v4(),
            virtual_key_id: Some(key.id),
            caller: "ci-runner".to_owned(),
            host: "karpathy".to_owned(),
            billing_mode: BillingMode::Api,
            provider: Provider::Openai.into(),
            model: "gpt-5".to_owned(),
            usage: NormalizedUsage {
                input_tokens: 100,
                output_tokens: 50,
                ..Default::default()
            },
            cost_usd: 3.25,
            cost_basis: None,
            status_code: 200,
            duration_ms: 120,
            created_at: now,
            launch_id: None,
            hc_terminal: None,
            agent_key: None,
            session_id: None,
            trace_id: None,
            details: SpendEventDetails::default(),
        })
        .await?;

    let spent = store
        .spend_since(key.id, now - chrono::Duration::hours(1))
        .await?;
    assert!((spent - 3.25).abs() < 1e-9);

    let summary = store
        .summarize_spend(now - chrono::Duration::hours(1))
        .await?;
    assert_eq!(summary.len(), 1);
    assert_eq!(summary[0].request_count, 1);

    let alias = store
        .upsert_alias(ModelAlias {
            alias: "fast".to_owned(),
            target_provider: Provider::Groq.into(),
            target_model: "llama-3.3-70b".to_owned(),
            fallback_provider: None,
            fallback_model: None,
            fallback_chain: Vec::new(),
            retry_on_statuses: Vec::new(),
            enabled: true,
            updated_at: now,
        })
        .await?;
    assert_eq!(alias.target_provider, Provider::Groq.into());
    assert_eq!(store.list_aliases().await?.len(), 1);
    store.delete_alias("fast").await?;
    assert!(store.list_aliases().await?.is_empty());

    Ok(())
}

#[tokio::test]
async fn memory_store_quotas_priorities_and_traces() -> Result<(), GatewayError> {
    let store = MemoryStore::new();
    let now = Utc::now();

    store
        .upsert_quota_snapshot(QuotaSnapshot {
            provider: Provider::Anthropic.into(),
            account_key: "default".to_owned(),
            source_cli: "claude".to_owned(),
            host: "macbook".to_owned(),
            plan_tier: Some("max".to_owned()),
            credits_balance: None,
            windows: vec![QuotaWindow {
                window_id: "5h".to_owned(),
                window_label: "5-hour".to_owned(),
                window_kind: "rolling".to_owned(),
                used_percent: 42.5,
                resets_at: Some(now + chrono::Duration::hours(2)),
            }],
            captured_at: now,
        })
        .await?;
    assert_eq!(store.list_quotas().await?.len(), 1);

    store.set_priority(Provider::Anthropic, 1).await?;
    store.set_priority(Provider::Openai, 2).await?;
    let priorities = store.list_priorities().await?;
    assert_eq!(priorities.len(), 2);
    assert_eq!(priorities[0].provider, Provider::Anthropic.into());

    store.record_trace_archive(sample_trace(now)).await?;

    let traces = store
        .query_traces(TraceQuery {
            session_id: Some("sess-1".to_owned()),
            ..Default::default()
        })
        .await?;
    assert_eq!(traces.len(), 1);
    Ok(())
}

#[tokio::test]
async fn usage_plan_survives_an_older_settings_snapshot() -> Result<(), GatewayError> {
    let store = MemoryStore::new();
    let usage_at = Utc::now();
    let settings_at = usage_at - chrono::Duration::hours(1);
    store
        .upsert_quota_snapshot(QuotaSnapshot {
            provider: Provider::Xai.into(),
            account_key: "default".to_owned(),
            source_cli: crate::types::GROK_USAGE_SOURCE_CLI.to_owned(),
            host: "macbook".to_owned(),
            plan_tier: Some("Premium".to_owned()),
            credits_balance: None,
            windows: vec![QuotaWindow {
                window_id: "weekly".to_owned(),
                window_label: "Weekly".to_owned(),
                window_kind: "weekly".to_owned(),
                used_percent: 20.5,
                resets_at: Some(usage_at),
            }],
            captured_at: usage_at,
        })
        .await?;
    store
        .upsert_quota_snapshot(QuotaSnapshot {
            provider: Provider::Xai.into(),
            account_key: "default".to_owned(),
            source_cli: "grok-cli".to_owned(),
            host: "macbook".to_owned(),
            plan_tier: Some("SuperGrok".to_owned()),
            credits_balance: None,
            windows: vec![QuotaWindow {
                window_id: "requests".to_owned(),
                window_label: "requests limit".to_owned(),
                window_kind: "requests".to_owned(),
                used_percent: 10.0,
                resets_at: None,
            }],
            captured_at: settings_at,
        })
        .await?;

    let quotas = store.list_quotas().await?;
    assert_eq!(quotas.len(), 1);
    assert_eq!(quotas[0].plan_tier.as_deref(), Some("Premium"));
    assert_eq!(quotas[0].source_cli, crate::types::GROK_USAGE_SOURCE_CLI);
    assert_eq!(quotas[0].windows.len(), 2);

    store
        .upsert_quota_snapshot(QuotaSnapshot {
            provider: Provider::Xai.into(),
            account_key: "default".to_owned(),
            source_cli: "grok-cli".to_owned(),
            host: "macbook".to_owned(),
            plan_tier: Some("SuperGrok".to_owned()),
            credits_balance: None,
            windows: vec![QuotaWindow {
                window_id: "requests".to_owned(),
                window_label: "requests limit".to_owned(),
                window_kind: "requests".to_owned(),
                used_percent: 11.0,
                resets_at: None,
            }],
            captured_at: usage_at + chrono::Duration::minutes(5),
        })
        .await?;
    let replaced = store.list_quotas().await?;
    assert_eq!(replaced[0].plan_tier.as_deref(), Some("SuperGrok"));
    Ok(())
}
