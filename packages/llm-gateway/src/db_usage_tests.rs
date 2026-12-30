use super::*;
use crate::db::MemoryStore;
use crate::types::{BillingMode, TraceArchiveRow, TraceQuery, TurnFilter};
use crate::types::{GatewayStore, NormalizedUsage, Provider, SpendEventDetails};
use chrono::Duration;
use uuid::Uuid;

struct SpendFixture<'a> {
    host: &'a str,
    model: &'a str,
    created_at: DateTime<Utc>,
    launch_id: Option<&'a str>,
    agent_key: Option<&'a str>,
    session_id: Option<&'a str>,
    hc_terminal: Option<&'a str>,
    trace_id: Option<&'a str>,
}

fn sample_spend(f: SpendFixture<'_>) -> SpendEventRecord {
    SpendEventRecord {
        id: Uuid::new_v4(),
        virtual_key_id: None,
        caller: "antigravity".to_owned(),
        host: f.host.to_owned(),
        billing_mode: BillingMode::Subscription,
        provider: Provider::Google.into(),
        model: f.model.to_owned(),
        usage: NormalizedUsage {
            input_tokens: 1000,
            cached_input_tokens: 400,
            cache_read_tokens: 10,
            cache_write_tokens: 20,
            output_tokens: 200,
            reasoning_tokens: 50,
            ..Default::default()
        },
        cost_usd: 0.75,
        cost_basis: None,
        status_code: 200,
        duration_ms: 500,
        created_at: f.created_at,
        launch_id: f.launch_id.map(ToOwned::to_owned),
        hc_terminal: f.hc_terminal.map(ToOwned::to_owned),
        agent_key: f.agent_key.map(ToOwned::to_owned),
        session_id: f.session_id.map(ToOwned::to_owned),
        trace_id: f.trace_id.map(ToOwned::to_owned),
        details: SpendEventDetails::default(),
    }
}

#[tokio::test]
async fn memory_store_session_usage_groups_aggregates_and_filters() -> Result<(), GatewayError> {
    let store = MemoryStore::new();
    let now = Utc::now();

    // Two turns in the same launch_id group (older + newer model/trace)
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "gemini-4-flash",
            created_at: now - Duration::minutes(10),
            launch_id: Some("launch-1"),
            agent_key: Some("antigravity:a1"),
            session_id: Some("sess-1"),
            hc_terminal: Some("t16w"),
            trace_id: Some("trace-old"),
        }))
        .await?;
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "gemini-4-neon-high",
            created_at: now - Duration::minutes(1),
            launch_id: Some("launch-1"),
            agent_key: None,
            session_id: None,
            hc_terminal: Some("t16w"),
            trace_id: Some("trace-new"),
        }))
        .await?;

    // One turn keyed only by host:hc_terminal
    store
        .record_spend(sample_spend(SpendFixture {
            host: "karpathy",
            model: "claude-sonnet-4-6",
            created_at: now - Duration::minutes(5),
            launch_id: None,
            agent_key: None,
            session_id: None,
            hc_terminal: Some("t9a"),
            trace_id: Some("trace-term"),
        }))
        .await?;

    // One unattributed turn (must be excluded)
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "gpt-5",
            created_at: now,
            launch_id: None,
            agent_key: None,
            session_id: None,
            hc_terminal: None,
            trace_id: Some("trace-none"),
        }))
        .await?;

    let all = store
        .summarize_session_usage(SessionUsageQuery::with_since(now - Duration::hours(1)))
        .await?;
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].launch_id.as_deref(), Some("launch-1"));
    assert_eq!(all[0].agent_key.as_deref(), Some("antigravity:a1"));
    assert_eq!(all[0].session_id.as_deref(), Some("sess-1"));
    assert_eq!(all[0].latest_model, "gemini-4-neon-high");
    assert_eq!(all[0].last_trace_id.as_deref(), Some("trace-new"));
    assert_eq!(all[0].turn_count, 2);
    assert_eq!(all[0].input_tokens, 2000);
    assert_eq!(all[0].cached_input_tokens, 800);
    assert_eq!(all[0].cache_read_tokens, 20);
    assert_eq!(all[0].cache_write_tokens, 40);
    assert_eq!(all[0].output_tokens, 400);
    assert_eq!(all[0].reasoning_tokens, 100);
    assert!((all[0].cost_usd - 1.50).abs() < 1e-9);
    assert_eq!(all[1].hc_terminal.as_deref(), Some("t9a"));

    let mut filtered = SessionUsageQuery::with_since(now - Duration::hours(1));
    filtered.host = Some("karpathy".to_owned());
    let karpathy_only = store.summarize_session_usage(filtered).await?;
    assert_eq!(karpathy_only.len(), 1);
    assert_eq!(karpathy_only[0].host, "karpathy");

    let mut by_launch = SessionUsageQuery::with_since(now - Duration::hours(1));
    by_launch.launch_ids = vec!["launch-1".to_owned()];
    let launch_only = store.summarize_session_usage(by_launch).await?;
    assert_eq!(launch_only.len(), 1);
    assert_eq!(launch_only[0].launch_id.as_deref(), Some("launch-1"));

    let mut combined = SessionUsageQuery::with_since(now - Duration::hours(1));
    combined.launch_ids = vec!["launch-1".to_owned()];
    combined.agent_keys = vec!["non-existent".to_owned()];
    let combined_rows = store.summarize_session_usage(combined).await?;
    assert_eq!(combined_rows.len(), 1);
    Ok(())
}

#[tokio::test]
async fn memory_store_query_traces_filters_by_attribution_and_since() -> Result<(), GatewayError> {
    let store = MemoryStore::new();
    let now = Utc::now();

    let mk_row = |span: &str,
                  host: &str,
                  launch: Option<&str>,
                  agent: Option<&str>,
                  started: DateTime<Utc>| TraceArchiveRow {
        trace_id: format!("trace-{span}"),
        span_id: span.to_owned(),
        parent_span_id: None,
        billing_mode: BillingMode::Subscription,
        provider: Provider::Anthropic.into(),
        model: "claude-sonnet-4-6".to_owned(),
        caller: "claude".to_owned(),
        host: host.to_owned(),
        session_id: Some("s1".to_owned()),
        launch_id: launch.map(ToOwned::to_owned),
        hc_terminal: Some("t16w".to_owned()),
        agent_key: agent.map(ToOwned::to_owned),
        subject_kind: None,
        subject_id: None,
        archive_bucket: "llm-archive".to_owned(),
        archive_key: format!("k/{span}.json.gz"),
        sha256: "abc".to_owned(),
        compressed_bytes: 100,
        uncompressed_bytes: 300,
        input_tokens: 10,
        output_tokens: 20,
        cost_usd: 0.01,
        cost_basis: None,
        cost_basis_model: None,
        status_code: 200,
        started_at: started,
    };

    store
        .record_trace_archive(mk_row(
            "s1",
            "macbook",
            Some("lid-1"),
            Some("ak-1"),
            now - Duration::hours(2),
        ))
        .await?;
    store
        .record_trace_archive(mk_row(
            "s2",
            "karpathy",
            Some("lid-2"),
            Some("ak-2"),
            now - Duration::minutes(5),
        ))
        .await?;

    let by_launch = store
        .query_traces(TraceQuery {
            launch_id: Some("lid-1".to_owned()),
            ..Default::default()
        })
        .await?;
    assert_eq!(by_launch.len(), 1);
    assert_eq!(by_launch[0].span_id, "s1");

    let by_agent_and_host = store
        .query_traces(TraceQuery {
            agent_key: Some("ak-2".to_owned()),
            filter: TurnFilter {
                host: vec!["karpathy".to_owned()],
                ..TurnFilter::default()
            },
            since: Some(now - Duration::minutes(30)),
            ..Default::default()
        })
        .await?;
    assert_eq!(by_agent_and_host.len(), 1);
    assert_eq!(by_agent_and_host[0].span_id, "s2");
    Ok(())
}

#[tokio::test]
async fn memory_store_session_usage_namespaces_identity_kinds() -> Result<(), GatewayError> {
    let store = MemoryStore::new();
    let now = Utc::now();

    // Same identifier text across launch_id, agent_key, session_id, and host:hc_terminal
    // must remain separate groups rather than colliding.
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "gemini-4-flash",
            created_at: now - Duration::minutes(4),
            launch_id: Some("shared-id"),
            agent_key: None,
            session_id: None,
            hc_terminal: None,
            trace_id: Some("trace-launch"),
        }))
        .await?;
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "claude-sonnet-4-6",
            created_at: now - Duration::minutes(3),
            launch_id: None,
            agent_key: Some("shared-id"),
            session_id: None,
            hc_terminal: None,
            trace_id: Some("trace-agent"),
        }))
        .await?;
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "gpt-5",
            created_at: now - Duration::minutes(2),
            launch_id: None,
            agent_key: None,
            session_id: Some("shared-id"),
            hc_terminal: None,
            trace_id: Some("trace-session"),
        }))
        .await?;
    store
        .record_spend(sample_spend(SpendFixture {
            host: "shared",
            model: "gpt-5",
            created_at: now - Duration::minutes(1),
            launch_id: None,
            agent_key: None,
            session_id: None,
            hc_terminal: Some("id"),
            trace_id: Some("trace-terminal"),
        }))
        .await?;
    store
        .record_spend(sample_spend(SpendFixture {
            host: "macbook",
            model: "gpt-5",
            created_at: now,
            launch_id: None,
            agent_key: None,
            session_id: Some("shared:id"),
            hc_terminal: None,
            trace_id: Some("trace-session-colon"),
        }))
        .await?;

    let rows = store
        .summarize_session_usage(SessionUsageQuery::with_since(now - Duration::hours(1)))
        .await?;
    assert_eq!(rows.len(), 5);
    assert!(rows.iter().all(|r| r.turn_count == 1));
    Ok(())
}

#[path = "db_usage_tests/parity_tests.rs"]
mod parity_tests;
#[cfg(feature = "postgres-tests")]
#[path = "db_usage_tests/postgres_tests.rs"]
mod postgres_tests;
