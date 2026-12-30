use super::parity_tests::{parity_fixture_events, parity_queries};
use super::*;
use crate::anthropic_batch::test_store::IsolatedSchema;
use chrono::TimeZone;
use serde_json::Value;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn walk_plan_stats(
    node: &Value,
    temp_written: &mut i64,
    temp_read: &mut i64,
    bad_nodes: &mut Vec<String>,
) {
    if let Some(n) = node.get("Temp Written Blocks").and_then(Value::as_i64) {
        *temp_written += n;
    }
    if let Some(n) = node.get("Temp Read Blocks").and_then(Value::as_i64) {
        *temp_read += n;
    }
    if let Some(node_type) = node.get("Node Type").and_then(Value::as_str)
        && node_type == "CTE Scan"
    {
        bad_nodes.push(format!("unexpected CTE Scan: {node}"));
    }
    if let Some(space_type) = node.get("Sort Space Type").and_then(Value::as_str)
        && space_type == "Disk"
    {
        bad_nodes.push(format!("external disk sort: {node}"));
    }
    if let Some(children) = node.get("Plans").and_then(Value::as_array) {
        for child in children {
            walk_plan_stats(child, temp_written, temp_read, bad_nodes);
        }
    }
}

#[tokio::test]
async fn postgres_summarize_session_usage_matches_memory_store() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let pg = schema.replica().await?;
    let mem = MemoryStore::new();
    let base = Utc
        .with_ymd_and_hms(2026, 12, 30, 5, 0, 0)
        .single()
        .ok_or("invalid base timestamp")?;

    let events = parity_fixture_events(base);
    for ev in &events {
        pg.record_spend(ev.clone()).await?;
        mem.record_spend(ev.clone()).await?;
    }

    for (label, query) in parity_queries(base) {
        let pg_rows = pg.summarize_session_usage(query.clone()).await?;
        let mem_rows = mem.summarize_session_usage(query).await?;
        assert_eq!(pg_rows, mem_rows, "parity mismatch for query '{label}'");
    }

    // Duplicate rows (duplicate_of IS NOT NULL) must be excluded from both counts and latest_id.
    let dup_id = Uuid::from_u128(999);
    let mut dup = sample_spend(SpendFixture {
        host: "macbook",
        model: "should-not-win-duplicate",
        created_at: base + Duration::minutes(20),
        launch_id: Some("launch-tie-prefix"),
        agent_key: None,
        session_id: None,
        hc_terminal: None,
        trace_id: Some("zzzz-dup"),
    });
    dup.id = dup_id;
    pg.record_spend(dup).await?;
    sqlx::query("UPDATE spend_events SET duplicate_of = $1 WHERE id = $2")
        .bind(Uuid::from_u128(2))
        .bind(dup_id)
        .execute(pg.pool())
        .await?;

    let mut dup_check = SessionUsageQuery::with_since(base);
    dup_check.launch_ids = vec!["launch-tie-prefix".to_owned()];
    let pg_after_dup = pg.summarize_session_usage(dup_check.clone()).await?;
    let mem_without_dup = mem.summarize_session_usage(dup_check).await?;
    assert_eq!(pg_after_dup, mem_without_dup);

    // Equal (created_at, trace_id) breaks ties deterministically by larger id::text.
    let t_id_tie = base + Duration::minutes(30);
    let low_id = Uuid::from_u128(100);
    let high_id = Uuid::from_u128(u128::MAX - 100);
    for (id, model) in [(low_id, "low-uuid-model"), (high_id, "high-uuid-model")] {
        let mut ev = sample_spend(SpendFixture {
            host: "macbook",
            model,
            created_at: t_id_tie,
            launch_id: Some("launch-id-tie"),
            agent_key: None,
            session_id: None,
            hc_terminal: None,
            trace_id: Some("same-trace"),
        });
        ev.id = id;
        pg.record_spend(ev).await?;
    }
    let mut id_tie_query = SessionUsageQuery::with_since(base);
    id_tie_query.launch_ids = vec!["launch-id-tie".to_owned()];
    let id_tie_rows = pg.summarize_session_usage(id_tie_query).await?;
    assert_eq!(id_tie_rows.len(), 1);
    assert_eq!(id_tie_rows[0].latest_model, "high-uuid-model");
    assert_eq!(id_tie_rows[0].turn_count, 2);

    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_summarize_session_usage_plan_avoids_temp_spills() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let pg = schema.replica().await?;
    let base = Utc
        .with_ymd_and_hms(2026, 12, 30, 5, 0, 0)
        .single()
        .ok_or("invalid base timestamp")?;

    sqlx::query(
        "INSERT INTO spend_events ( \
           id, caller, host, billing_mode, provider, model, \
           input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
           output_tokens, reasoning_tokens, cost_usd, status_code, duration_ms, \
           created_at, launch_id, agent_key, session_id, hc_terminal, trace_id \
         ) \
         SELECT md5(g::text)::uuid, 'codex', \
                CASE WHEN g % 2 = 0 THEN 'macbook' ELSE 'karpathy' END, \
                'subscription', 'openai', 'gpt-5-' || (g % 5), \
                100, 10, 5, 5, 50, 10, 0.25, 200, 120, \
                $1 + make_interval(secs => g), \
                'launch-' || (g % 25), \
                'agent-' || (g % 25), \
                'session-' || (g % 25), \
                'term-' || (g % 25), \
                'trace-' || lpad(g::text, 8, '0') \
         FROM generate_series(1, 2500) AS g",
    )
    .bind(base)
    .execute(pg.pool())
    .await?;

    sqlx::query("ANALYZE spend_events")
        .execute(pg.pool())
        .await?;

    let query = SessionUsageQuery::with_since(base);
    let rows = pg.summarize_session_usage(query.clone()).await?;
    assert_eq!(rows.len(), 25);
    assert!(rows.iter().all(|r| r.turn_count == 100));

    let mut tx = pg.pool().begin().await?;
    sqlx::query("SET LOCAL work_mem = '4MB'")
        .execute(&mut *tx)
        .await?;

    let mut explain: QueryBuilder<Postgres> =
        QueryBuilder::new("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ");
    push_summarize_session_usage_query(&mut explain, &query);
    let plan_json: Value = explain.build_query_scalar().fetch_one(&mut *tx).await?;
    tx.commit().await?;

    let root = plan_json
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("Plan"))
        .ok_or("missing root Plan in EXPLAIN JSON")?;

    let mut temp_written = 0;
    let mut temp_read = 0;
    let mut bad_nodes = Vec::new();
    walk_plan_stats(root, &mut temp_written, &mut temp_read, &mut bad_nodes);

    assert_eq!(
        temp_written, 0,
        "expected 0 temp written blocks: {plan_json}"
    );
    assert_eq!(temp_read, 0, "expected 0 temp read blocks: {plan_json}");
    assert!(
        bad_nodes.is_empty(),
        "unexpected plan nodes: {bad_nodes:?}\n{plan_json}"
    );

    schema.drop().await?;
    Ok(())
}
