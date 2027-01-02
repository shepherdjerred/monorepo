//! What Hub's workbench needs from the reports: lists of values, totals and stable pages.

use super::*;
use crate::reports::sessions::SessionCursor;

#[tokio::test]
async fn postgres_session_pages_do_not_change_when_turns_arrive() -> TestResult {
    let fixture = Fixture::create().await?;
    // Two share a timestamp.
    for (key, minutes_ago) in [("a", 5), ("b", 6), ("c", 6), ("d", 7), ("e", 8)] {
        fixture
            .spend(minutes_ago, json!({"session_id": key}))
            .await?;
    }
    let (all, mut window) = (TurnFilter::default(), fixture.last_day());
    let mut after = None;
    let mut seen = Vec::new();
    loop {
        let (rows, next) = fixture
            .reports
            .sessions(window, &all, 2, after.take())
            .await?;
        assert!(rows.iter().all(|row| row.get("tie").is_none()));
        assert!(rows.iter().all(|row| row["request_count"] == 1));
        seen.extend(rows.into_iter().map(|mut row| row["session_key"].take()));
        let Some(next) = next else { break };
        let parsed = SessionCursor::parse(&next.encode())?;
        assert_eq!(parsed, next);
        window = parsed.window;
        after = Some(parsed);
        // The last session continues and a new one starts, both after the first page was read.
        for key in ["e", "new"] {
            fixture.spend(-1, json!({"session_id": key})).await?;
        }
    }
    seen[1..3].sort_by_key(Value::to_string);
    assert_eq!(json!(seen), json!(["a", "b", "c", "d", "e"]));
    for raw in ["", "1:2:3", "1:2:3:x:y", "a:2:3:x"] {
        assert!(SessionCursor::parse(raw).is_err(), "{raw}");
    }
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_filters_take_several_values_and_select_turns() -> TestResult {
    let fixture = Fixture::create().await?;
    let turns = [
        json!({"session_id": "s", "host": "a,b", "status_code": 404}),
        json!({"session_id": "s", "host": "c", "status_code": 503, "cost_basis": "recorded"}),
        json!({"session_id": "s", "host": "it's", "provider": "kimi", "cost_basis": "unknown"}),
        // From before cost bases, with cached input only.
        json!({"session_id": "s", "host": "d", "cost_basis": null, "cost_usd": 0,
               "input_tokens": 0, "output_tokens": 0, "cached_input_tokens": 5}),
    ];
    for (minutes_ago, columns) in (1..).zip(turns) {
        fixture.spend(minutes_ago, columns).await?;
    }
    for (query, expected) in [
        ("", 4),
        ("host=a,b", 1),
        ("host=a%2Cb&host=c&host=it%27s", 3),
        ("host=%27%20OR%201=1", 0),
        ("host=", 4),
        ("provider=moonshot&provider=openai", 4),
        ("provider=moonshot", 1),
        ("status_class=4xx&status_class=5xx", 2),
        ("status_min=404&status_max=499", 1),
        ("cost_basis=recorded&cost_basis=unknown", 2),
        ("unpriced_only=true", 2),
        ("host=c&host=d&unpriced_only=true", 1),
        ("model=gpt-6.1-sol&model=x&caller=codex&billing_mode=api", 4),
    ] {
        let uri = format!("/?{query}").parse()?;
        let pairs = axum::extract::Query::<Vec<(String, String)>>::try_from_uri(&uri)?;
        let filter = TurnFilter::from_pairs(&pairs)?;
        let window = fixture.last_day();
        let (sessions, _) = fixture.reports.sessions(window, &filter, 10, None).await?;
        let turns = sessions
            .first()
            .map_or_else(|| json!(0), |s| s["request_count"].clone());
        assert_eq!(turns, expected, "sessions?{query}");
        let spend = fixture
            .reports
            .grouped_spend(window, GroupBy::Total, &filter, false)
            .await?;
        assert_eq!(spend[0]["request_count"], expected, "spend?{query}");
    }
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_total_spend_takes_percentiles_from_turns() -> TestResult {
    let fixture = Fixture::create().await?;
    let total = async |daily| {
        let (window, all) = (fixture.last_day(), TurnFilter::default());
        fixture
            .reports
            .grouped_spend(window, GroupBy::Total, &all, daily)
            .await
    };
    let empty = total(false).await?;
    assert_eq!((empty.len(), &empty[0]["request_count"]), (1, &json!(0)));
    assert_eq!(empty[0]["duration_ms_p95"], Value::Null);
    assert!(total(true).await?.is_empty());

    let cached = json!({"model": "gpt-6.1-sol", "input_tokens": 1_000_000,
                        "cached_input_tokens": 500_000, "duration_ms": 1000});
    let mut subscription = cached.clone();
    subscription["billing_mode"] = json!("subscription");
    fixture.spend(10, cached).await?;
    fixture.spend(20, subscription).await?;
    for minutes_ago in 30..49 {
        let quick = json!({"model": "gpt-6-luna", "duration_ms": 100});
        fixture.spend(minutes_ago, quick).await?;
    }
    let rows = total(false).await?;
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row["request_count"], 21);
    // The 20th of 21 turns. Averaging the p95 of each group would say 550 or 700.
    assert_eq!(row["duration_ms_p95"], 1000.0);
    assert_eq!(row["duration_ms_p50"], 100.0);
    assert_eq!(
        (&row["group_value"], &row["billing_mode"]),
        (&Value::Null, &Value::Null)
    );
    assert_eq!(row["api_cost_usd"], 20.0);
    assert_eq!(row["subscription_equivalent_usd"], 1.0);
    assert!(row.get("cache_savings_usd").is_none());
    for field in ["api_cache_savings_usd", "subscription_cache_savings_usd"] {
        let saved = row[field].as_f64().unwrap_or_default();
        assert!((saved - 0.95).abs() < 1e-9, "{field}: {saved}");
    }
    let daily = total(true).await?;
    assert_eq!((daily.len(), &daily[0]["day"]), (1, &json!("2026-12-20")));
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_turns_that_look_alike_name_their_own_archives() -> TestResult {
    let fixture = Fixture::create().await?;
    for (minutes_ago, span) in [
        (4, json!("a")),
        (3, json!("b")),
        (2, json!("c")),
        (1, json!(null)),
    ] {
        let turn = json!({"session_id": "s", "trace_id": "t", "span_id": span});
        fixture.spend(minutes_ago, turn).await?;
    }
    for (span, key) in [("a", "k/a"), ("b", "k/b")] {
        let archive = json!({"span_id": span, "archive_key": key});
        fixture.trace("t", archive).await?;
    }
    // Another trace may use the same span ID.
    let other = json!({"span_id": "c", "archive_key": "k/other"});
    fixture.trace("t2", other).await?;
    let turns = fixture.reports.session_turns("s", 10, 0).await?;
    let archives: Vec<_> = turns
        .iter()
        .map(|turn| json!([turn["span_id"], turn["archive_key"]]))
        .collect();
    let expected = [
        json!(["a", "k/a"]),
        json!(["b", "k/b"]),
        json!(["c", null]),
        json!([null, null]),
    ];
    assert_eq!(archives, expected);
    fixture.schema.drop().await?;
    Ok(())
}
