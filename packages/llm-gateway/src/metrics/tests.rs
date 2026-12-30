use super::*;
use crate::archive::ArchiveConfig;
use crate::db::MemoryStore;
use crate::lifecycle::TELEMETRY_LIMIT;
use crate::types::BudgetPeriod;
use crate::types::limits::BudgetScope;
use crate::types::routing::{FallbackAttempt, FallbackOutcome, FallbackReason};
use crate::types::{
    BillingMode, CallerContext, NormalizedUsage, QuotaWindow, TelemetrySink, TraceQuery,
};
use chrono::{TimeZone, Utc};
use serde_json::json;
use std::collections::HashMap;

fn test_pipeline(store: Arc<MemoryStore>) -> Result<TelemetryPipeline, GatewayError> {
    let archive = ArchiveClient::new(ArchiveConfig {
        endpoint: None,
        bucket: "llm-archive".to_owned(),
        access_key: None,
        secret_key: None,
        region: "us-east-1".to_owned(),
        extra_secrets: Vec::new(),
    })?;
    let otlp = OtlpTraceExporter::new(None, "llm-gateway".to_owned(), Vec::new())?;
    Ok(TelemetryPipeline::new(store, archive, otlp))
}

#[test]
fn renders_every_prometheus_metric_with_bounded_labels() -> Result<(), Box<dyn std::error::Error>> {
    let metrics = GatewayMetrics::new();
    let ts = Utc
        .with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
        .single()
        .ok_or("invalid timestamp")?;

    let turn = CapturedTurn {
        trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
        span_id: "0123456789abcdef".to_owned(),
        parent_span_id: None,
        billing_mode: BillingMode::Api,
        provider: Provider::Openai,
        model: "gpt-4o".to_owned(),
        response_model: None,
        operation: "chat".to_owned(),
        endpoint: "/v1/chat/completions".to_owned(),
        caller: CallerContext {
            caller: "scout-backend".to_owned(),
            workload: "summary".to_owned(),
            host: "karpathy".to_owned(),
            session_id: Some("unbounded-session-999".to_owned()),
            ..Default::default()
        },
        status_code: 200,
        duration_ms: 450,
        usage: NormalizedUsage {
            input_tokens: 100,
            cached_input_tokens: 20,
            output_tokens: 50,
            ..Default::default()
        },
        ttft_ms: None,
        catalog_cost_usd: Some(0.0025),
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: None,
        cost_basis_model: None,
        fallback_count: 0,
        tier_rate_missing: false,
        request_headers: HashMap::new(),
        response_headers: HashMap::new(),
        request_body: json!({}),
        response_body: json!({}),
        started_at: ts,
        ended_at: ts,
    };

    metrics.record_turn(&turn);
    metrics.record_quota(&QuotaSnapshot {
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
            resets_at: Some(ts),
        }],
        captured_at: ts,
    });
    metrics.record_budget_rejected(
        "scout-backend",
        Provider::Openai,
        RejectionReason::BudgetDaily,
    );
    metrics.record_soft_limit_exceeded(
        "scout-backend",
        Provider::Openai,
        SoftLimit {
            scope: BudgetScope::Provider,
            period: BudgetPeriod::Weekly,
        },
    );
    metrics.record_budget_utilization(BudgetScope::Provider, "openai", BudgetPeriod::Daily, 0.8);
    metrics.record_budget_utilization(
        BudgetScope::VirtualKey,
        "scout-backend",
        BudgetPeriod::Monthly,
        0.5,
    );
    metrics.record_unrecorded_tunnel("api2.cursor.sh", UnrecordedReason::Passthrough);
    metrics.record_fallback_attempt(FallbackAttempt {
        from: Provider::Openai,
        to: Provider::Groq,
        reason: FallbackReason::Status(503),
        outcome: FallbackOutcome::Served,
    });
    metrics.record_turn(&CapturedTurn {
        catalog_cost_usd: None,
        ttft_ms: Some(120),
        fallback_count: 0,
        tier_rate_missing: true,
        usage: NormalizedUsage {
            service_tier: Some("priority".to_owned()),
            ..turn.usage.clone()
        },
        ..turn.clone()
    });
    metrics.record_turn(&CapturedTurn {
        catalog_cost_usd: None,
        status_code: 404,
        model: "invented-model".to_owned(),
        usage: NormalizedUsage::default(),
        ..turn.clone()
    });

    let output = metrics.render_metrics()?;
    assert!(output.contains("gateway_llm_requests_total"));
    assert!(output.contains("gateway_llm_request_duration_seconds"));
    assert!(output.contains("gateway_llm_tokens_total"));
    assert!(output.contains("gateway_llm_cost_usd_total"));
    assert!(output.contains("gateway_subscription_quota_used_ratio"));
    assert!(output.contains("gateway_subscription_quota_reset_timestamp_seconds"));
    assert!(output.contains("gateway_budget_rejected_total"));
    assert!(!output.contains("unbounded-session-999"));
    assert!(!output.contains("0123456789abcdef0123456789abcdef"));
    assert!(output.contains("0.425"));
    let dims = r#"provider="openai",model="gpt-4o",billing_mode="api",caller="scout-backend""#;
    for line in [
        r#"gateway_budget_rejected_total{provider="openai",caller="scout-backend",reason="budget_daily"} 1"#.to_owned(),
        r#"gateway_budget_soft_limit_exceeded_total{provider="openai",caller="scout-backend",scope="provider",period="weekly"} 1"#.to_owned(),
        r#"gateway_budget_utilization_ratio{scope="provider",target="openai",period="daily"} 0.8"#.to_owned(),
        r#"gateway_budget_utilization_ratio{scope="virtual_key",target="scout-backend",period="monthly"} 0.5"#.to_owned(),
        r#"gateway_fallback_attempts_total{from_provider="openai",to_provider="groq",reason="http_503",outcome="served"} 1"#.to_owned(),
        r#"gateway_connect_unrecorded_total{host="api2.cursor.sh",reason="passthrough"} 1"#.to_owned(),
        r#"gateway_archive_body_cuts_total{reason="capture_full"} 0"#.to_owned(),
        r#"gateway_llm_tier_rate_missing_total{provider="openai",model="gpt-4o",tier="priority"} 1"#.to_owned(),
        format!("gateway_llm_unpriced_requests_total{{{dims}}} 1"),
        format!("gateway_llm_ttft_seconds_count{{{dims}}} 1"),
    ] {
        assert!(output.contains(&line), "missing {line} in {output}");
    }
    assert!(!output.contains("invented-model"));
    Ok(())
}

#[tokio::test]
async fn telemetry_pipeline_persists_archive_and_quota() -> Result<(), Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let pipeline = test_pipeline(store.clone())?;

    let ts = Utc
        .with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
        .single()
        .ok_or("invalid timestamp")?;
    let turn = CapturedTurn {
        trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
        span_id: "0123456789abcdef".to_owned(),
        parent_span_id: None,
        billing_mode: BillingMode::Subscription,
        provider: Provider::Anthropic,
        model: "claude-sonnet-4-6".to_owned(),
        response_model: None,
        operation: "chat".to_owned(),
        endpoint: "/v1/messages".to_owned(),
        caller: CallerContext {
            caller: "codex".to_owned(),
            workload: "coding".to_owned(),
            host: "karpathy".to_owned(),
            ..Default::default()
        },
        status_code: 200,
        duration_ms: 1200,
        usage: NormalizedUsage {
            input_tokens: 200,
            output_tokens: 100,
            ..Default::default()
        },
        ttft_ms: None,
        catalog_cost_usd: Some(0.01),
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: None,
        cost_basis_model: None,
        fallback_count: 0,
        tier_rate_missing: false,
        request_headers: HashMap::new(),
        response_headers: HashMap::new(),
        request_body: json!({"messages": [{"role": "user", "content": "hi"}]}),
        response_body: json!({"content": [{"type": "text", "text": "hello"}]}),
        started_at: ts,
        ended_at: ts,
    };

    pipeline.record_turn(turn.clone()).await;
    pipeline
        .process_event_now(TelemetryEvent::Turn(Box::new(turn.clone())))
        .await;

    let traces = store.query_traces(TraceQuery::default()).await?;
    assert_eq!(traces.len(), 1);
    assert_eq!(traces[0].archive_bucket, "llm-archive");

    let rendered = pipeline.render_metrics()?;
    assert!(rendered.contains("gateway_llm_requests_total"));

    for n in 1..=5 {
        let mut queued = turn.clone();
        queued.span_id = format!("{n:016x}");
        pipeline.record_turn(queued).await;
    }
    pipeline.finish(TELEMETRY_LIMIT).await;
    let traces = store.query_traces(TraceQuery::default()).await?;
    assert_eq!(traces.len(), 6, "what is queued is written before the end");
    Ok(())
}

#[tokio::test]
async fn refreshes_budget_utilization_ratios_and_clears_stale_series()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::attribution::{NewSpendEvent, build_spend_event};
    use crate::types::CreateVirtualKeyInput;
    use crate::types::admin::AdminStore;
    use crate::types::limits::{LimitStore, SharedBudgetEnforcement};

    let store = Arc::new(MemoryStore::new());
    let key = store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "orange".to_owned(),
                workload: "orange".to_owned(),
                owner: "jerred".to_owned(),
                ..Default::default()
            },
            "gw_orange".to_owned(),
            "hash_orange".to_owned(),
        )
        .await?;
    store
        .upsert_budget(key.id, BudgetPeriod::Monthly, Some(16.0), 20.0)
        .await?;
    let shared_openai = store
        .upsert_shared_budget(
            Some(Provider::Openai),
            BudgetPeriod::Daily,
            Some(20.0),
            40.0,
        )
        .await?;
    store
        .upsert_shared_budget(None, BudgetPeriod::Daily, Some(35.0), 70.0)
        .await?;
    // Warning-only shared budgets do not enforce a hard limit and must not emit utilization ratio.
    store
        .upsert_shared_budget_with_enforcement(
            Some(Provider::Anthropic),
            BudgetPeriod::Monthly,
            Some(10.0),
            20.0,
            SharedBudgetEnforcement {
                warning_only: true,
                ..Default::default()
            },
        )
        .await?;

    store
        .record_spend(build_spend_event(NewSpendEvent {
            caller: &CallerContext {
                virtual_key_id: Some(key.id),
                caller: key.name.clone(),
                host: "cluster".to_owned(),
                ..Default::default()
            },
            trace_id: None,
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: "gpt-6-luna".to_owned(),
            usage: NormalizedUsage::default(),
            cost_usd: 15.0,
            cost_basis: Some(CostBasis::Catalog),
            status_code: 200,
            duration_ms: 100,
            created_at: Utc::now(),
        }))
        .await?;

    let pipeline = test_pipeline(store.clone())?;

    let first = pipeline.scrape_metrics().await?;
    assert!(
        first.contains(
            r#"gateway_budget_utilization_ratio{scope="virtual_key",target="orange",period="monthly"} 0.75"#
        ),
        "{first}"
    );
    assert!(
        first.contains(
            r#"gateway_budget_utilization_ratio{scope="provider",target="openai",period="daily"} 0.375"#
        ),
        "{first}"
    );
    assert!(first.contains(
        r#"gateway_budget_utilization_ratio{scope="global",target="all",period="daily"}"#
    ));
    assert!(!first.contains(r#"target="anthropic""#));

    // Removing a budget or disabling a key clears its stale utilization gauge on the next scrape.
    store.delete_shared_budget(shared_openai.id).await?;
    store.set_virtual_key_enabled(key.id, false).await?;
    let second = pipeline.scrape_metrics().await?;
    assert!(!second.contains(r#"target="openai""#), "{second}");
    assert!(!second.contains(r#"target="orange""#), "{second}");
    assert!(second.contains(r#"target="all""#), "{second}");

    pipeline.finish(TELEMETRY_LIMIT).await;
    Ok(())
}

async fn seed_virtual_key_budget(
    store: &MemoryStore,
    index: usize,
    spend_usd: f64,
) -> Result<(), GatewayError> {
    use crate::attribution::{NewSpendEvent, build_spend_event};
    use crate::types::CreateVirtualKeyInput;

    let name = format!("vk-{index:03}");
    let key = store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: name.clone(),
                workload: "test".to_owned(),
                owner: "jerred".to_owned(),
                ..Default::default()
            },
            format!("gw_{index:03}"),
            format!("hash_{index:03}"),
        )
        .await?;
    store
        .upsert_budget(key.id, BudgetPeriod::Daily, None, 10.0)
        .await?;
    if spend_usd > 0.0 {
        store
            .record_spend(build_spend_event(NewSpendEvent {
                caller: &CallerContext {
                    virtual_key_id: Some(key.id),
                    caller: name,
                    host: "cluster".to_owned(),
                    ..Default::default()
                },
                trace_id: None,
                billing_mode: BillingMode::Api,
                provider: Provider::Openai,
                model: "gpt-6-luna".to_owned(),
                usage: NormalizedUsage::default(),
                cost_usd: spend_usd,
                cost_basis: Some(CostBasis::Catalog),
                status_code: 200,
                duration_ms: 100,
                created_at: Utc::now(),
            }))
            .await?;
    }
    Ok(())
}

#[tokio::test]
async fn budget_utilization_isolates_caller_limiter_and_takes_max_on_overflow()
-> Result<(), Box<dyn std::error::Error>> {
    let store = Arc::new(MemoryStore::new());
    let pipeline = test_pipeline(store.clone())?;

    // Saturate the request-caller label limiter (256 slots) before scraping budgets.
    for i in 0..260 {
        pipeline.metrics().record_budget_rejected(
            &format!("ephemeral-caller-{i}"),
            Provider::Openai,
            RejectionReason::BudgetDaily,
        );
    }

    // First add 256 virtual keys and scrape so `budget_targets` fills all 256 slots cleanly,
    // proving request callers did not crowd out configured virtual-key budget targets.
    for i in 0..256 {
        seed_virtual_key_budget(&store, i, if i == 0 { 2.5 } else { 0.0 }).await?;
    }

    let first = pipeline.scrape_metrics().await?;
    assert!(
        first.contains(
            r#"gateway_budget_utilization_ratio{scope="virtual_key",target="vk-000",period="daily"} 0.25"#
        ),
        "virtual key target must not be crowded out by request callers"
    );

    // Add two more keys that deterministically overflow into `target="other"` with ratios
    // 0.95 and 0.1; the aggregated gauge must keep the maximum ratio regardless of iteration order.
    for (i, spend) in [(256, 9.5), (257, 1.0)] {
        seed_virtual_key_budget(&store, i, spend).await?;
    }

    let second = pipeline.scrape_metrics().await?;
    assert!(
        second.contains(
            r#"gateway_budget_utilization_ratio{scope="virtual_key",target="other",period="daily"} 0.95"#
        ),
        "overflowing virtual keys must aggregate by max ratio: {second}"
    );

    pipeline.finish(TELEMETRY_LIMIT).await;
    Ok(())
}
