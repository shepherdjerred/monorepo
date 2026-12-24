use super::spend::GroupBy;
use super::*;
use crate::admin::tests::test_catalog;
use crate::anthropic_batch::test_store::IsolatedSchema;
use crate::types::{GatewayStore, Provider, TraceCursor, TraceQuery, TurnFilter};
use chrono::{Duration, TimeZone};
use serde_json::json;
use uuid::Uuid;

mod hub;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

struct Fixture {
    schema: IsolatedSchema,
    reports: Reports,
    now: DateTime<Utc>,
}

impl Fixture {
    async fn create() -> TestResult<Self> {
        let schema = IsolatedSchema::create().await?;
        let pool = schema.replica().await?.pool().clone();
        let now = Utc
            .with_ymd_and_hms(2026, 12, 20, 12, 0, 0)
            .single()
            .ok_or("invalid time")?;
        Ok(Self {
            schema,
            reports: Reports::new(pool.clone(), pool, test_catalog()?),
            now,
        })
    }

    fn last_day(&self) -> Window {
        Window {
            since: self.now - Duration::days(1),
            until: self.now,
        }
    }

    /// Insert a spend event from its columns; the rest keep these defaults.
    async fn spend(&self, minutes_ago: i64, columns: Value) -> TestResult {
        let mut row = json!({
            "id": Uuid::new_v4(), "caller": "codex", "host": "alpha", "billing_mode": "api",
            "provider": "openai", "model": "gpt-6.1-sol", "cost_usd": 1.0, "status_code": 200,
            "duration_ms": 100, "input_tokens": 1000, "cached_input_tokens": 0,
            "cache_read_tokens": 0, "cache_write_tokens": 0, "output_tokens": 10,
            "reasoning_tokens": 0, "cache_write_5m_tokens": 0, "cache_write_1h_tokens": 0,
            "audio_input_tokens": 0, "cached_audio_input_tokens": 0, "audio_output_tokens": 0,
            "web_search_requests": 0, "complimentary_discount_usd": 0, "fallback_count": 0,
            "cost_basis": "catalog", "created_at": self.now - Duration::minutes(minutes_ago)
        });
        if let (Some(row), Some(columns)) = (row.as_object_mut(), columns.as_object()) {
            row.extend(columns.clone());
        }
        sqlx::query(
            "INSERT INTO spend_events \
             SELECT * FROM jsonb_populate_record(NULL::spend_events, $1)",
        )
        .bind(row)
        .execute(self.reports.pool())
        .await?;
        Ok(())
    }

    async fn trace(&self, id: &str, columns: Value) -> TestResult {
        let mut row = json!({
            "trace_id": id, "span_id": "s", "billing_mode": "api", "provider": "openai",
            "model": "gpt-6.1-sol", "caller": "codex", "host": "alpha", "archive_bucket": "b",
            "archive_key": "k", "sha256": "x", "compressed_bytes": 1, "uncompressed_bytes": 1,
            "input_tokens": 1, "output_tokens": 1, "cost_usd": 1.0, "status_code": 200,
            "cost_basis": "catalog", "started_at": self.now - Duration::minutes(5)
        });
        if let (Some(row), Some(columns)) = (row.as_object_mut(), columns.as_object()) {
            row.extend(columns.clone());
        }
        sqlx::query(
            "INSERT INTO trace_archive_index \
             SELECT * FROM jsonb_populate_record(NULL::trace_archive_index, $1)",
        )
        .bind(row)
        .execute(self.reports.pool())
        .await?;
        Ok(())
    }
}

#[tokio::test]
async fn postgres_grouped_spend_keeps_estimates_apart_and_prices_cache_savings() -> TestResult {
    let fixture = Fixture::create().await?;
    fixture
        .spend(
            10,
            json!({"cached_input_tokens": 500_000, "input_tokens": 1_000_000}),
        )
        .await?;
    fixture
        .spend(
            20,
            json!({"status_code": 500, "duration_ms": 300, "ttft_ms": 40}),
        )
        .await?;
    let subscription = json!({"billing_mode": "subscription", "cost_usd": 7.0});
    fixture.spend(30, subscription).await?;
    // Outside the window: its end is exclusive.
    fixture.spend(0, json!({"cost_usd": 100.0})).await?;

    let all = TurnFilter::default();
    let report = |daily| {
        let window = fixture.last_day();
        fixture
            .reports
            .grouped_spend(window, GroupBy::Model, &all, daily)
    };
    let rows = report(false).await?;
    assert_eq!(rows.len(), 2);
    let (api, subscription) = (&rows[0], &rows[1]);
    assert_eq!(api["group_value"], "gpt-6.1-sol");
    assert_eq!(
        (&api["request_count"], &api["error_count"]),
        (&json!(2), &json!(1))
    );
    assert_eq!(api["api_cost_usd"], 2.0);
    assert_eq!(api["subscription_equivalent_usd"], 0.0);
    assert_eq!(api["duration_ms_p50"], 200.0);
    assert_eq!(api["ttft_ms_p95"], 40.0);
    // Half a million tokens at $0.10 instead of $2 per million.
    let saved = api["cache_savings_usd"].as_f64().unwrap_or_default();
    assert!((saved - 0.95).abs() < 1e-9, "{saved}");
    assert_eq!(subscription["subscription_equivalent_usd"], 7.0);
    assert_eq!(subscription["api_cost_usd"], 0.0);
    assert!(api.get("day").is_none());
    assert_eq!(report(true).await?[0]["day"], "2026-12-20");
    for group_by in [
        GroupBy::Caller,
        GroupBy::Provider,
        GroupBy::VirtualKey,
        GroupBy::Host,
        GroupBy::BillingMode,
    ] {
        let window = fixture.last_day();
        let rows = fixture
            .reports
            .grouped_spend(window, group_by, &all, false)
            .await?;
        assert_eq!(rows.len(), 2, "{group_by:?}");
    }

    let unlisted = json!({"model": "mystery-1", "cost_basis": "unknown", "cost_usd": 0.0});
    fixture.spend(40, unlisted).await?;
    let catalog = fixture.reports.catalog(fixture.now).await?;
    let listed = |id: &str| {
        let observed = catalog["observed_30d"].as_array().into_iter().flatten();
        observed
            .into_iter()
            .find(|row| row["model"] == id)
            .map(|row| {
                (
                    row["catalog_id"].clone(),
                    row["unpriced_request_count"].clone(),
                )
            })
    };
    assert_eq!(
        listed("gpt-6.1-sol"),
        Some((json!("gpt-6.1-sol"), json!(0)))
    );
    assert_eq!(listed("mystery-1"), Some((Value::Null, json!(1))));
    assert!(
        catalog["models"]
            .as_array()
            .is_some_and(|models| models.len() > 10)
    );
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_grouped_spend_is_complete_or_refused() -> TestResult {
    let fixture = Fixture::create().await?;
    let add_callers = async |first: usize, last: usize| {
        sqlx::query(
            "INSERT INTO spend_events (id, caller, host, billing_mode, provider, model, \
               status_code, created_at) \
             SELECT gen_random_uuid(), 'caller-' || n, 'h', 'api', 'openai', 'm', 200, $3 \
             FROM generate_series($1, $2) n",
        )
        .bind(i32::try_from(first).unwrap_or_default())
        .bind(i32::try_from(last).unwrap_or_default())
        .bind(fixture.now - Duration::minutes(1))
        .execute(fixture.reports.pool())
        .await
    };
    let (window, all) = (fixture.last_day(), TurnFilter::default());
    let report = || {
        fixture
            .reports
            .grouped_spend(window, GroupBy::Caller, &all, true)
    };
    add_callers(1, spend::MAX_GROUPS).await?;
    assert_eq!(report().await?.len(), spend::MAX_GROUPS);
    add_callers(spend::MAX_GROUPS + 1, spend::MAX_GROUPS + 1).await?;
    let refused = report().await;
    assert!(
        matches!(&refused, Err(GatewayError::BadRequest(why)) if why.contains("shorter window")),
        "{refused:?}"
    );
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_sessions_group_turns_by_their_best_key() -> TestResult {
    let fixture = Fixture::create().await?;
    let turns = [
        (
            9,
            json!({"session_id": "s1", "launch_id": "l1", "trace_id": "t1"}),
        ),
        (
            8,
            json!({"session_id": "s1", "trace_id": "t2", "model": "gpt-6-luna", "fallback_count": 2}),
        ),
        (
            7,
            json!({"launch_id": "l1", "trace_id": "t3", "host": "beta"}),
        ),
        (6, json!({"trace_id": "t4"})),
        (5, json!({})),
    ];
    for (minutes_ago, columns) in turns {
        fixture.spend(minutes_ago, columns).await?;
    }
    let sessions = async |filter: TurnFilter| {
        fixture
            .reports
            .sessions(fixture.last_day(), &filter, 10, None)
            .await
            .map(|(rows, _)| rows)
    };
    let rows = sessions(TurnFilter::default()).await?;
    let keys: Vec<_> = rows.iter().map(|row| row["session_key"].clone()).collect();
    assert_eq!(keys, [json!("t4"), json!("l1"), json!("s1")]);
    let session = &rows[2];
    assert_eq!(session["request_count"], 2);
    assert_eq!(session["fallback_count"], 2);
    assert_eq!(session["models"], json!(["gpt-6-luna", "gpt-6.1-sol"]));
    assert_eq!(session["launch_id"], "l1");
    let beta = TurnFilter {
        host: vec!["beta".to_owned()],
        provider: vec![Provider::Openai.into()],
        ..TurnFilter::default()
    };
    assert_eq!(sessions(beta).await?.len(), 1);

    let trace_ids = async |key: &str, limit, offset| -> Result<Vec<Value>, GatewayError> {
        let turns = fixture.reports.session_turns(key, limit, offset).await?;
        Ok(turns
            .into_iter()
            .map(|mut turn| turn["trace_id"].take())
            .collect())
    };
    assert_eq!(trace_ids("s1", 10, 0).await?, [json!("t1"), json!("t2")]);
    assert_eq!(trace_ids("s1", 1, 1).await?, [json!("t2")]);
    assert_eq!(trace_ids("l1", 10, 0).await?, [json!("t3")]);
    assert_eq!(trace_ids("t4", 10, 0).await?, [json!("t4")]);
    assert!(trace_ids("t1", 10, 0).await?.is_empty());
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_facets_ignore_only_their_own_filter() -> TestResult {
    let fixture = Fixture::create().await?;
    fixture.trace("a", json!({})).await?;
    fixture
        .trace("b", json!({"host": "beta", "status_code": 429}))
        .await?;
    let old = json!({"host": "beta", "provider": "kimi", "cost_basis": null, "cost_usd": 0});
    fixture.trace("c", old).await?;
    let facets = async |filter: TurnFilter| {
        let query = TraceQuery {
            filter,
            ..TraceQuery::default()
        };
        fixture.reports.facets(&query).await
    };
    let alpha = TurnFilter {
        host: vec!["alpha".to_owned()],
        ..TurnFilter::default()
    };
    let found = facets(alpha).await?;
    let hosts = json!([{"value": "beta", "count": 2}, {"value": "alpha", "count": 1}]);
    assert_eq!(found["host"], hosts);
    assert_eq!(found["provider"], json!([{"value": "openai", "count": 1}]));
    let unpriced = TurnFilter {
        unpriced_only: true,
        ..TurnFilter::default()
    };
    let found = facets(unpriced).await?;
    assert_eq!(
        found["provider"],
        json!([{"value": "moonshot", "count": 1}])
    );
    assert_eq!(found["cost_basis"].as_array().map(Vec::len), Some(2));
    let refused = TurnFilter {
        status_min: Some(400),
        status_max: Some(499),
        ..TurnFilter::default()
    };
    let found = facets(refused).await?;
    assert_eq!(found["host"], json!([{"value": "beta", "count": 1}]));
    assert_eq!(
        found["status_class"][0],
        json!({"value": "2xx", "count": 2})
    );
    let classes = TurnFilter {
        host: vec!["alpha".to_owned(), "beta".to_owned()],
        status_class: vec![4, 5],
        ..TurnFilter::default()
    };
    let found = facets(classes).await?;
    assert_eq!(found["host"], json!([{"value": "beta", "count": 1}]));
    assert_eq!(found["status_class"].as_array().map(Vec::len), Some(2));
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_traces_page_without_gaps_or_repeats() -> TestResult {
    let fixture = Fixture::create().await?;
    let store = fixture.schema.replica().await?;
    // Two share a timestamp, so the page boundary has to fall back to the IDs.
    for (id, minutes) in [("a", 1), ("b", 2), ("c", 2), ("d", 3)] {
        let started_at = json!({"started_at": fixture.now - Duration::minutes(minutes)});
        fixture.trace(id, started_at).await?;
    }
    let mut seen = Vec::new();
    let mut after = None;
    loop {
        let page = TraceQuery {
            limit: Some(1),
            filter: TurnFilter {
                model: vec!["gpt-6.1-sol".to_owned()],
                ..TurnFilter::default()
            },
            until: Some(fixture.now),
            after,
            ..TraceQuery::default()
        };
        let Some(row) = store.query_traces(page).await?.pop() else {
            break;
        };
        after = Some(TraceCursor::parse(&TraceCursor::of(&row).encode())?);
        seen.push(row.trace_id);
    }
    assert_eq!(seen, ["a", "c", "b", "d"]);
    let (spans, _) = crate::db::traces::trace_spans(fixture.reports.pool(), "b").await?;
    assert_eq!(spans.len(), 1);
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_fleet_joins_heartbeats_with_subscription_traffic() -> TestResult {
    let fixture = Fixture::create().await?;
    let beat = |body: Value| serde_json::from_value::<fleet::Heartbeat>(body);
    // The body that `toolkit` sends.
    let alpha = json!({
        "host": "alpha", "toolkit_version": "0.1.0+abc1234", "proxy_enabled": true,
        "ca_not_after": "2027-01-01T00:00:00.000Z", "installed_clis": ["claude", "codex"]
    });
    let mut later = alpha.clone();
    later["proxy_enabled"] = json!(false);
    later["ca_not_after"] = Value::Null;
    for body in [alpha, later] {
        let beat = beat(body)?;
        beat.check()?;
        fixture.reports.record_heartbeat(beat).await?;
    }
    let empty = json!({"host": " ", "toolkit_version": "1", "proxy_enabled": true, "ca_not_after": null, "installed_clis": []});
    assert!(beat(empty)?.check().is_err());
    let traffic = json!({"host": "beta", "billing_mode": "subscription", "caller": "claude-code"});
    fixture.spend(5, traffic).await?;
    fixture.spend(5, json!({"host": "gamma"})).await?;

    let hosts = fixture
        .reports
        .fleet(fixture.now - Duration::days(30))
        .await?;
    assert_eq!(hosts.len(), 2, "API traffic does not make a workstation");
    assert_eq!(hosts[0]["host"], "alpha");
    assert_eq!(hosts[0]["heartbeat"]["proxy_enabled"], false);
    assert_eq!(hosts[0]["heartbeat"]["ca_not_after"], Value::Null);
    assert_eq!(hosts[0]["harnesses"], json!([]));
    assert_eq!(hosts[1]["heartbeat"], Value::Null);
    assert_eq!(hosts[1]["harnesses"][0]["caller"], "claude-code");
    fixture.schema.drop().await?;
    Ok(())
}
