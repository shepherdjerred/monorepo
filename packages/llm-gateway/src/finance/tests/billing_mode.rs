//! Turns that a subscription paid for but that were recorded as `api`.

use super::duplicates::{copy, create_key, figures};
use super::*;
use crate::finance::billing_mode::BillingModeRequest;
use crate::finance::corrections::CorrectionReport;

const AT: &str = "2026-12-19T08:00:00Z";

async fn change(fixture: &Fixture, body: Value) -> Result<CorrectionReport, GatewayError> {
    let request: BillingModeRequest =
        serde_json::from_value(body).map_err(|err| GatewayError::BadRequest(err.to_string()))?;
    fixture.finance.change_billing_mode(&request).await
}

fn listed(id: Uuid, usd: f64) -> Value {
    json!({"id": id, "provider": "openai", "input_tokens": 100_000, "output_tokens": 10_000,
           "cost_usd": usd})
}

async fn archive(fixture: &Fixture, trace: &str, mode: &str) -> TestResult {
    sqlx::query(
        "INSERT INTO trace_archive_index (trace_id, span_id, billing_mode, provider, model, \
           caller, host, archive_bucket, archive_key, sha256, compressed_bytes, \
           uncompressed_bytes, input_tokens, output_tokens, cost_usd) \
         VALUES ($1, 'span', $2, 'openai', 'gpt-6.1-sol', 'c', 'h', 'b', 'k', 's', 1, 1, \
                 100000, 10000, 0.5)",
    )
    .bind(trace)
    .bind(mode)
    .execute(fixture.store().pool())
    .await?;
    Ok(())
}

/// Every column of every turn, and the billing mode of every archived trace.
async fn ledger(fixture: &Fixture) -> TestResult<Value> {
    let query = "SELECT jsonb_build_array( \
                   (SELECT jsonb_agg(to_jsonb(event) ORDER BY id) FROM spend_events event), \
                   (SELECT jsonb_object_agg(trace_id, billing_mode) FROM trace_archive_index))";
    let row = sqlx::query_scalar(query);
    Ok(row.fetch_one(fixture.store().pool()).await?)
}

#[tokio::test]
async fn postgres_a_corrected_turn_leaves_api_spend_and_undoing_it_is_exact() -> TestResult {
    let fixture = Fixture::create().await?;
    let wrong = fixture.turn(AT, copy("one", 0.5)).await?;
    let right = fixture.turn(AT, copy("two", 0.25)).await?;
    for trace in ["one", "two"] {
        archive(&fixture, trace, "api").await?;
    }
    let before = (ledger(&fixture).await?, figures(&fixture).await?);
    assert_eq!(before.1["shared"], json!([0.75, 0.75]));

    let request = |action: &str, dry_run: bool| json!({"action": action, "dry_run": dry_run, "rows": [listed(wrong, 0.5)]});
    // Without `dry_run`, nothing changes either.
    let rows = json!([listed(wrong, 0.5)]);
    let dry = change(&fixture, json!({"action": "correct", "rows": rows})).await?;
    assert_eq!((dry.dry_run, dry.changed, dry.unchanged), (true, 1, 0));
    close(dry.changed_usd, 0.5);
    assert_eq!(ledger(&fixture).await?, before.0);

    for _ in 0..2 {
        let done = change(&fixture, request("correct", false)).await?;
        assert_eq!((done.changed, done.unchanged), (1, 0));
        // `figures` also checks the daily totals against the turns.
        let corrected = figures(&fixture).await?;
        assert_eq!(corrected["shared"], json!([0.25, 0.25]));
        let again = change(&fixture, request("correct", false)).await?;
        assert_eq!((again.changed, again.unchanged), (0, 1));
        sqlx::query("SELECT rebuild_spend_daily_totals()")
            .execute(fixture.store().pool())
            .await?;
        assert_eq!(figures(&fixture).await?, corrected);

        // The turn keeps its cost and tokens, and only its own trace changed.
        let mut expected = before.0.clone();
        let turns = expected[0].as_array_mut().ok_or("no turns")?;
        for turn in turns.iter_mut().filter(|turn| turn["id"] == json!(wrong)) {
            turn["billing_mode"] = json!("subscription");
            turn["recorded_billing_mode"] = json!("api");
        }
        expected[1]["one"] = json!("subscription");
        assert_eq!(ledger(&fixture).await?, expected);

        assert_eq!(change(&fixture, request("undo", false)).await?.changed, 1);
        assert_eq!(ledger(&fixture).await?, before.0);
        assert_eq!(figures(&fixture).await?, before.1);
    }
    // Undoing what was never corrected does nothing.
    let never = json!({"action": "undo", "dry_run": false, "rows": [listed(right, 0.25)]});
    assert_eq!(change(&fixture, never).await?.unchanged, 1);
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_a_billing_mode_list_that_does_not_fit_changes_nothing() -> TestResult {
    let fixture = Fixture::create().await?;
    let key = create_key(&fixture).await?;
    let good = fixture.turn(AT, copy("one", 0.25)).await?;
    let mut keyed = copy("two", 0.25);
    keyed["virtual_key_id"] = json!(key);
    let keyed = fixture.turn(AT, keyed).await?;
    let mut hidden = copy("one", 0.25);
    hidden["duplicate_of"] = json!(good);
    let hidden = fixture.turn(AT, hidden).await?;
    let mut plan = copy("three", 0.25);
    plan["billing_mode"] = json!("subscription");
    let plan = fixture.turn(AT, plan).await?;
    let elsewhere = fixture.turn(AT, copy("four", 0.25)).await?;
    archive(&fixture, "four", "subscription").await?;
    let before = ledger(&fixture).await?;

    let edited = |field: &str, value: Value| {
        let mut row = listed(good, 0.25);
        row[field] = value;
        row
    };
    for (row, reason) in [
        (listed(Uuid::new_v4(), 0.25), "no such turn"),
        (listed(keyed, 0.25), "recorded this turn for a key"),
        (listed(hidden, 0.25), "marked as a duplicate"),
        (listed(plan, 0.25), "did not say api"),
        (listed(elsewhere, 0.25), "archived trace"),
        (edited("provider", json!("anthropic")), "provider"),
        (edited("input_tokens", json!(1)), "not what the list says"),
        (edited("output_tokens", json!(1)), "not what the list says"),
        (edited("cost_usd", json!(0.26)), "not what the list says"),
    ] {
        let dry = change(&fixture, json!({"action": "correct", "rows": [row]})).await?;
        let refused = dry.refused.first().ok_or(reason)?;
        assert!(refused.reason.contains(reason), "{}", refused.reason);
        // One bad row stops the good one too, unless they are the same turn.
        let other = fixture.turn(AT, copy("five", 0.5)).await?;
        let live_run = json!({"action": "correct", "dry_run": false,
                              "rows": [listed(other, 0.5), row]});
        assert!(change(&fixture, live_run).await.is_err(), "{reason}");
        sqlx::query("DELETE FROM spend_events WHERE id = $1")
            .bind(other)
            .execute(fixture.store().pool())
            .await?;
    }
    let twice = json!([listed(good, 0.25), listed(good, 0.25)]);
    let twice = json!({"action": "correct", "rows": twice});
    assert!(change(&fixture, twice).await.is_err());
    assert_eq!(ledger(&fixture).await?, before);

    // PostgreSQL itself refuses a correction of a key's turn.
    let forced = sqlx::query(
        "UPDATE spend_events SET billing_mode = 'subscription', recorded_billing_mode = 'api' \
         WHERE id = $1",
    )
    .bind(keyed)
    .execute(fixture.store().pool())
    .await;
    assert!(forced.is_err());
    fixture.schema.drop().await?;
    Ok(())
}
