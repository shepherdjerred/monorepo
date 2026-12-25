//! Migrations 0006 and 0007 against a populated table, and the columns they add.

use super::*;
use crate::anthropic_batch::test_store::postgres_batch_test_store;
use sqlx::{Connection, PgConnection};

type TestResult = Result<(), Box<dyn std::error::Error>>;

/// The insert issued by replicas still running the previous release.
const PREVIOUS_RELEASE_INSERT: &str = "INSERT INTO spend_events \
    (id, virtual_key_id, caller, host, billing_mode, provider, model, \
     input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
     output_tokens, reasoning_tokens, cost_usd, status_code, duration_ms, created_at, \
     launch_id, hc_terminal, agent_key, session_id, trace_id, cost_basis) \
    VALUES ($1, NULL, 'c', 'h', 'api', 'openai', 'm', 1, 0, 0, 0, 2, 0, 0.5, 200, 3, NOW(), \
     NULL, NULL, NULL, NULL, NULL, 'catalog')";

async fn insert_as_previous_release(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query(PREVIOUS_RELEASE_INSERT)
        .bind(Uuid::new_v4())
        .execute(conn)
        .await?;
    Ok(())
}

async fn table_file(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT pg_relation_filenode('spend_events')::BIGINT")
        .fetch_one(conn)
        .await
}

#[tokio::test]
async fn postgres_spend_details_migration_keeps_the_previous_release_working() -> TestResult {
    let store = postgres_batch_test_store().await?;
    let schema = format!("migration_{}", Uuid::new_v4().simple());
    let mut conn = store.pool().acquire().await?.detach();
    let mut other = store.pool().acquire().await?.detach();
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&mut conn)
        .await?;
    for session in [&mut conn, &mut other] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "SET search_path TO {schema}; SET lock_timeout = '2s'"
        )))
        .execute(session)
        .await?;
    }
    for sql in [
        include_str!("../../../migrations/0001_init.sql"),
        include_str!("../../../migrations/0002_agent_attribution.sql"),
        include_str!("../../../migrations/0003_cost_basis.sql"),
        include_str!("../../../migrations/0004_anthropic_batches.sql"),
        include_str!("../../../migrations/0005_anthropic_batch_reconciliation.sql"),
    ] {
        sqlx::raw_sql(sql).execute(&mut conn).await?;
    }
    insert_as_previous_release(&mut conn).await?;
    let file_before = table_file(&mut conn).await?;

    let mut migration = conn.begin().await?;
    sqlx::raw_sql(include_str!(
        "../../../migrations/0006_spend_event_details.sql"
    ))
    .execute(&mut *migration)
    .await?;
    migration.commit().await?;
    assert_eq!(
        table_file(&mut conn).await?,
        file_before,
        "the table must not be rewritten"
    );
    insert_as_previous_release(&mut other).await?;

    let mut validation = conn.begin().await?;
    sqlx::raw_sql(include_str!(
        "../../../migrations/0007_validate_spend_event_cost_basis.sql"
    ))
    .execute(&mut *validation)
    .await?;
    // Inserts proceed while the validating transaction still holds its lock.
    insert_as_previous_release(&mut other).await?;
    validation.commit().await?;

    let (rows, defaulted): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE audio_input_tokens = 0 \
         AND web_search_requests = 0 AND complimentary_discount_usd = 0 \
         AND ttft_ms IS NULL AND gross_catalog_cost_usd IS NULL) FROM spend_events",
    )
    .fetch_one(&mut conn)
    .await?;
    assert_eq!((rows, defaulted), (3, 3));
    let invalid = sqlx::query("UPDATE spend_events SET cost_basis = 'guessed'")
        .execute(&mut conn)
        .await;
    assert!(invalid.is_err());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
        .execute(&mut conn)
        .await?;
    Ok(())
}

#[tokio::test]
async fn postgres_spend_details_round_trip_through_the_insert() -> TestResult {
    let store = postgres_batch_test_store().await?;
    let id = Uuid::new_v4();
    store
        .record_spend(SpendEventRecord {
            id,
            virtual_key_id: None,
            caller: "c".to_owned(),
            host: "h".to_owned(),
            billing_mode: BillingMode::Api,
            provider: Provider::Openai.into(),
            model: "m".to_owned(),
            usage: NormalizedUsage {
                service_tier: Some("flex".to_owned()),
                cache_write_5m_tokens: 1,
                cache_write_1h_tokens: 2,
                audio_input_tokens: 3,
                cached_audio_input_tokens: 4,
                audio_output_tokens: 5,
                audio_duration_seconds: Some(6.5),
                web_search_requests: 7,
                ..NormalizedUsage::default()
            },
            cost_usd: 0.0,
            cost_basis: Some(crate::types::CostBasis::NotApplicable),
            status_code: 404,
            duration_ms: 1,
            created_at: Utc::now(),
            launch_id: None,
            hc_terminal: None,
            agent_key: None,
            session_id: None,
            trace_id: None,
            details: SpendEventDetails {
                response_model: Some("r".to_owned()),
                ttft_ms: Some(8),
                cost_basis_model: Some("b".to_owned()),
                gross_catalog_cost_usd: Some(9.0),
                complimentary_discount_usd: 10.0,
                fallback_count: 11,
                span_id: Some("s".to_owned()),
                estimated_cost_usd: Some(12.0),
            },
        })
        .await?;
    let row: serde_json::Value =
        sqlx::query_scalar("SELECT to_jsonb(s) FROM spend_events s WHERE id = $1")
            .bind(id)
            .fetch_one(store.pool())
            .await?;
    for (column, expected) in [
        ("cost_basis", serde_json::json!("not_applicable")),
        ("response_model", serde_json::json!("r")),
        ("service_tier", serde_json::json!("flex")),
        ("ttft_ms", serde_json::json!(8)),
        ("cache_write_5m_tokens", serde_json::json!(1)),
        ("cache_write_1h_tokens", serde_json::json!(2)),
        ("audio_input_tokens", serde_json::json!(3)),
        ("cached_audio_input_tokens", serde_json::json!(4)),
        ("audio_output_tokens", serde_json::json!(5)),
        ("audio_duration_seconds", serde_json::json!(6.5)),
        ("web_search_requests", serde_json::json!(7)),
        ("cost_basis_model", serde_json::json!("b")),
        ("gross_catalog_cost_usd", serde_json::json!(9)),
        ("complimentary_discount_usd", serde_json::json!(10)),
        ("fallback_count", serde_json::json!(11)),
        ("span_id", serde_json::json!("s")),
        ("estimated_cost_usd", serde_json::json!(12)),
    ] {
        assert_eq!(row.get(column), Some(&expected), "{column}");
    }
    let summary = store
        .summarize_spend(Utc::now() - chrono::Duration::minutes(1))
        .await?;
    assert!(summary.iter().all(|r| r.unpriced_request_count == 0));
    sqlx::query("DELETE FROM spend_events WHERE id = $1")
        .bind(id)
        .execute(store.pool())
        .await?;
    Ok(())
}
