//! Migration 0019: turns that repeat another turn.

use super::*;
use crate::anthropic_batch::ledger::{budget_debit_since, shared_debit_since};
use crate::db_usage::{SessionUsageQuery, summarize_session_usage_pg};
use crate::finance::corrections::CorrectionReport;
use crate::finance::duplicates::DuplicatesRequest;
use crate::reports::spend::GroupBy;
use crate::reports::{Reports, Window};
use crate::types::{SpendLedger, TurnFilter};

const SINCE: &str = "2026-12-01T00:00:00Z";
const UNTIL: &str = "2026-12-24T00:00:00Z";

async fn change(fixture: &Fixture, body: Value) -> Result<CorrectionReport, GatewayError> {
    let request: DuplicatesRequest =
        serde_json::from_value(body).map_err(|err| GatewayError::BadRequest(err.to_string()))?;
    fixture.finance.change_duplicates(&request).await
}

fn duplicate(id: Uuid, of: Uuid, usd: f64) -> Value {
    json!({"id": id, "duplicate_of": of, "input_tokens": 100_000, "output_tokens": 10_000,
           "cost_usd": usd})
}

pub(super) fn copy(trace: &str, usd: f64) -> Value {
    json!({"trace_id": trace, "cost_usd": usd, "cost_basis": "catalog", "session_id": trace})
}

pub(super) async fn create_key(fixture: &Fixture) -> TestResult<Uuid> {
    let input = CreateVirtualKeyInput {
        name: "svc".to_owned(),
        ..CreateVirtualKeyInput::default()
    };
    let store = fixture.store();
    let key = store.create_virtual_key(input, "gw_a".to_owned(), "hash".to_owned());
    Ok(key.await?.id)
}

/// Every figure that recorded spend feeds.
pub(super) async fn figures(fixture: &Fixture) -> TestResult<Value> {
    let store = fixture.store();
    let pool = store.pool();
    let reports = Reports::new(pool.clone(), pool.clone(), test_catalog()?);
    let (since, until) = (SINCE.parse::<DateTime<Utc>>()?, UNTIL.parse()?);
    let window = Window { since, until };
    let filter = TurnFilter::default();
    let span = DaySpan::new(day("2026-12-01")?, day("2026-12-23")?)?;
    let check = reports.check_budget_totals().await?;
    assert_eq!(check["different"], 0, "{check}");
    let mut shared = Vec::new();
    for source in ["totals", "turns"] {
        let mut tx = pool.begin().await?;
        sqlx::query("UPDATE budget_sums SET source = $1")
            .bind(source)
            .execute(&mut *tx)
            .await?;
        shared.push(shared_debit_since(&mut *tx, Some(Provider::Openai), since).await?);
    }
    assert_eq!(shared.first(), shared.last());
    let usage = SessionUsageQuery::with_since(since);
    let dry_run = serde_json::from_value(json!({}))?;
    Ok(json!({
        "shared": shared,
        "total": reports.grouped_spend(window, GroupBy::Total, &filter, false).await?,
        "daily": store.daily_spend(since, until).await?,
        "summary": store.summarize_spend(since).await?,
        "sessions": reports.sessions(window, &filter, 50, None).await?.0,
        "turns": reports.session_turns("one", 50, 0).await?,
        "usage": summarize_session_usage_pg(pool, usage).await?,
        "finance": fixture.finance.daily(span, until).await?,
        "unpriced": fixture.finance.backfill_prices(&dry_run, until).await?.scanned,
    }))
}

#[tokio::test]
async fn postgres_marking_removes_duplicates_from_every_figure_and_unmarking_restores_them()
-> TestResult {
    let fixture = Fixture::create().await?;
    let key = create_key(&fixture).await?;
    let mut live = copy("one", 0.25);
    live["virtual_key_id"] = json!(key);
    let live = fixture.turn("2026-12-19T08:00:00Z", live).await?;
    let root = fixture
        .turn("2026-12-19T23:59:59Z", copy("two", 0.5))
        .await?;
    let plan =
        json!({"billing_mode": "subscription", "cost_usd": 3.0, "cost_basis": "api_equivalent"});
    fixture.turn("2026-12-19T09:00:00Z", plan).await?;
    let once = figures(&fixture).await?;

    // Two copies of the first call, and an unpriced copy of the second on the next day.
    let first = fixture
        .turn("2026-12-19T08:00:01Z", copy("one", 0.25))
        .await?;
    let second = fixture
        .turn("2026-12-19T08:00:02Z", copy("one", 0.25))
        .await?;
    let unpriced = json!({"trace_id": "two", "session_id": "two"});
    let unpriced = fixture.turn("2026-12-20T00:00:00Z", unpriced).await?;
    let all = figures(&fixture).await?;
    assert_eq!(all["shared"], json!([1.25, 1.25]));
    assert_eq!(all["unpriced"], 1);

    let rows = json!([
        duplicate(first, live, 0.25),
        duplicate(second, live, 0.25),
        duplicate(unpriced, root, 0.0)
    ]);
    let request =
        |action: &str, dry_run: bool| json!({"action": action, "dry_run": dry_run, "rows": rows});
    // Without `dry_run`, nothing changes either.
    let dry = change(&fixture, json!({"action": "mark", "rows": rows})).await?;
    assert_eq!((dry.dry_run, dry.changed, dry.unchanged), (true, 3, 0));
    close(dry.changed_usd, 0.5);
    assert!(dry.refused.is_empty());
    assert_eq!(figures(&fixture).await?, all);

    let since = SINCE.parse()?;
    let of_key = async || budget_debit_since(fixture.store().pool(), key, since).await;
    for _ in 0..2 {
        let marked = change(&fixture, request("mark", false)).await?;
        assert_eq!(marked.changed, 3);
        assert_eq!(figures(&fixture).await?, once);
        assert_eq!(of_key().await?.to_bits(), 0.25_f64.to_bits());
        let again = change(&fixture, request("mark", false)).await?;
        assert_eq!((again.changed, again.unchanged), (0, 3));
        // The price backfill leaves the unpriced copy alone.
        let live_run = serde_json::from_value(json!({"dry_run": false}))?;
        let until = UNTIL.parse()?;
        let backfill = fixture.finance.backfill_prices(&live_run, until).await?;
        assert_eq!(backfill.scanned, 0);
        sqlx::query("SELECT rebuild_spend_daily_totals()")
            .execute(fixture.store().pool())
            .await?;
        assert_eq!(figures(&fixture).await?, once);

        let restored = change(&fixture, request("unmark", false)).await?;
        assert_eq!(restored.changed, 3);
        assert_eq!(figures(&fixture).await?, all);
        assert_eq!(of_key().await?.to_bits(), 0.25_f64.to_bits());
    }
    assert_eq!(fixture.price(unpriced).await?, (0.0, "unknown".to_owned()));
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_a_list_that_does_not_fit_the_ledger_changes_nothing() -> TestResult {
    let fixture = Fixture::create().await?;
    let key = create_key(&fixture).await?;
    let at = "2026-12-19T08:00:00Z";
    let kept = fixture.turn(at, copy("one", 0.25)).await?;
    let good = fixture.turn(at, copy("one", 0.25)).await?;
    let mut live = copy("one", 0.25);
    live["virtual_key_id"] = json!(key);
    let live = fixture.turn(at, live).await?;
    let other_trace = fixture.turn(at, copy("two", 0.25)).await?;
    let unpriced = fixture.turn(at, copy("one", 0.0)).await?;
    // Turns that do not name their trace: of a key but too early, and close but of no key.
    let mut untraced = copy("one", 0.25);
    untraced["trace_id"] = json!(null);
    let stranger = fixture.turn(at, untraced.clone()).await?;
    untraced["virtual_key_id"] = json!(key);
    let early = fixture
        .turn("2026-12-19T06:59:59Z", untraced.clone())
        .await?;
    let close_by = fixture.turn("2026-12-19T07:30:00Z", untraced).await?;
    let missing = Uuid::new_v4();
    let before = figures(&fixture).await?;

    let mut tokens = duplicate(good, kept, 0.25);
    tokens["input_tokens"] = json!(1);
    for (row, reason) in [
        (duplicate(missing, kept, 0.25), "no such turn"),
        (duplicate(good, missing, 0.25), "does not exist"),
        (duplicate(live, kept, 0.25), "recorded this turn for a key"),
        (duplicate(good, good, 0.25), "its own duplicate"),
        (duplicate(other_trace, kept, 0.25), "differ in trace"),
        (duplicate(good, early, 0.25), "differ in trace"),
        (duplicate(good, stranger, 0.25), "differ in trace"),
        (duplicate(good, kept, 0.26), "not what the list says"),
        (tokens, "not what the list says"),
        (
            duplicate(good, unpriced, 0.25),
            "only the duplicate has a cost",
        ),
    ] {
        let dry = change(&fixture, json!({"action": "mark", "rows": [row]})).await?;
        assert_eq!(dry.changed, 0, "{reason}");
        let refused = dry.refused.first().ok_or(reason)?;
        assert!(refused.reason.contains(reason), "{}", refused.reason);
        // One bad row stops the good one too, unless they are the same turn.
        let good = duplicate(unpriced, kept, 0.0);
        let live_run = json!({"action": "mark", "dry_run": false, "rows": [good, row]});
        assert!(change(&fixture, live_run).await.is_err(), "{reason}");
    }
    let chain = json!([
        duplicate(good, unpriced, 0.25),
        duplicate(unpriced, kept, 0.0)
    ]);
    let chain = change(&fixture, json!({"action": "mark", "rows": chain})).await?;
    assert_eq!((chain.changed, chain.refused.len()), (1, 1));
    let old = json!({"action": "mark", "rows": [duplicate(good, close_by, 0.25)]});
    assert_eq!(change(&fixture, old).await?.changed, 1);
    let twice = json!([duplicate(good, kept, 0.25), duplicate(good, kept, 0.25)]);
    assert!(
        change(&fixture, json!({"action": "mark", "rows": twice}))
            .await
            .is_err()
    );
    assert_eq!(figures(&fixture).await?, before);

    // PostgreSQL itself refuses to hide a turn of a key.
    let hide = sqlx::query("UPDATE spend_events SET duplicate_of = $1 WHERE id = $2")
        .bind(kept)
        .bind(live)
        .execute(fixture.store().pool())
        .await;
    assert!(hide.is_err());

    // A marked turn cannot be the one to keep, nor the other way round.
    let mark =
        |id, of| json!({"action": "mark", "dry_run": false, "rows": [duplicate(id, of, 0.25)]});
    change(&fixture, mark(good, kept)).await?;
    assert!(change(&fixture, mark(kept, live)).await.is_err());
    let unmark = json!({"action": "unmark", "rows": [duplicate(good, live, 0.25)]});
    assert_eq!(change(&fixture, unmark).await?.refused.len(), 1);

    // Without the turn that counted, its duplicate counts again.
    sqlx::query("DELETE FROM spend_events WHERE id = $1")
        .bind(kept)
        .execute(fixture.store().pool())
        .await?;
    let shared = figures(&fixture).await?["shared"].clone();
    assert_eq!(shared, json!([1.5, 1.5]));
    fixture.schema.drop().await?;
    Ok(())
}
