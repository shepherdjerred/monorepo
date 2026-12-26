use super::reports::day_before;
use super::write_tests::{Admin, TestResult};
use crate::types::{GatewayStore, TraceArchiveRow};
use chrono::{Duration, Utc};
use serde_json::{Value, json};

async fn archive(admin: &Admin, id: &str, minutes_ago: i64, status_code: i32) -> TestResult {
    let row: TraceArchiveRow = serde_json::from_value(json!({
        "trace_id": id, "span_id": "s", "billing_mode": "api", "provider": "openai",
        "model": "m", "caller": "c", "host": "h", "archive_bucket": "b", "archive_key": "k",
        "sha256": "x", "compressed_bytes": 1, "uncompressed_bytes": 1, "input_tokens": 1,
        "output_tokens": 1, "cost_usd": 0.0, "status_code": status_code,
        "started_at": Utc::now() - Duration::minutes(minutes_ago)
    }))?;
    admin.store.record_trace_archive(row).await?;
    Ok(())
}

#[tokio::test]
async fn traces_are_filtered_and_paged_by_cursor() -> TestResult {
    let admin = Admin::new()?;
    for (id, minutes_ago, status) in [("a", 1, 200), ("b", 2, 429), ("c", 3, 500)] {
        archive(&admin, id, minutes_ago, status).await?;
    }
    let mut path = "/traces?limit=2&unpriced_only=true".to_owned();
    let mut pages = Vec::new();
    loop {
        let (status, headers, body) = admin.exchange("GET", &path, Value::Null).await?;
        assert_eq!(status, 200);
        let rows = body.as_array().into_iter().flatten();
        pages.push(rows.map(|row| row["trace_id"].clone()).collect::<Vec<_>>());
        let Some(cursor) = headers.get("x-next-cursor") else {
            break;
        };
        path = format!("/traces?limit=2&cursor={}", cursor.to_str()?);
    }
    assert_eq!(pages, [vec![json!("a"), json!("b")], vec![json!("c")]]);

    for (query, expected) in [
        ("status_min=400&status_max=499", 1),
        ("status_class=4xx&status_class=5xx", 2),
        ("host=x&host=h", 3),
        ("host=x,h", 0),
        ("provider=xai&provider=openai&host=", 3),
        ("model=other", 0),
        ("cost_basis=catalog", 0),
        ("until=2020-01-01T00:00:00Z", 0),
    ] {
        let path = format!("/traces?{query}");
        let (_, rows) = admin.send("GET", &path, Value::Null).await?;
        assert_eq!(rows.as_array().map(Vec::len), Some(expected), "{query}");
    }
    for query in ["cursor=nonsense", "cost_basis=guess", "status_class=404"] {
        let path = format!("/traces?{query}");
        assert_eq!(
            admin.send("GET", &path, Value::Null).await?.0,
            400,
            "{query}"
        );
    }
    Ok(())
}

#[test]
fn a_window_without_a_start_is_the_day_before_its_end() {
    let end = Utc::now() - Duration::days(30);
    assert_eq!(day_before(Some(end)), end - Duration::days(1));
    assert!(day_before(None) < Utc::now() - Duration::hours(23));
}
