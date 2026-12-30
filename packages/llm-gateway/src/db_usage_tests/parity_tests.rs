use super::*;

struct ParityRow<'a> {
    id: u128,
    host: &'a str,
    model: &'a str,
    offset: Duration,
    ids: [Option<&'a str>; 4], // [launch_id, agent_key, session_id, hc_terminal]
    trace_id: Option<&'a str>,
    provider: Provider,
    caller: &'a str,
    billing_mode: BillingMode,
    cost_usd: f64,
}

fn parity_event(base: DateTime<Utc>, row: ParityRow<'_>) -> SpendEventRecord {
    let mut ev = sample_spend(SpendFixture {
        host: row.host,
        model: row.model,
        created_at: base + row.offset,
        launch_id: row.ids[0],
        agent_key: row.ids[1],
        session_id: row.ids[2],
        hc_terminal: row.ids[3],
        trace_id: row.trace_id,
    });
    ev.id = Uuid::from_u128(row.id);
    ev.provider = row.provider.into();
    ev.caller = row.caller.to_owned();
    ev.billing_mode = row.billing_mode;
    ev.cost_usd = row.cost_usd;
    ev
}

pub(super) fn parity_fixture_events(base: DateTime<Utc>) -> Vec<SpendEventRecord> {
    use BillingMode::{Api, Subscription};
    use Provider::{Anthropic, Google, Openai};
    let rows = [
        // Group 1: same timestamp; non-null empty trace_id beats NULL even with nil vs high UUID.
        ParityRow {
            id: u128::MAX - 1,
            host: "macbook",
            model: "loser-null-trace",
            offset: Duration::minutes(10),
            ids: [
                Some("launch-tie-null"),
                Some("ak-tie-null"),
                Some("sess-tie-null"),
                Some("t-null"),
            ],
            trace_id: None,
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 0.25,
        },
        ParityRow {
            id: 1,
            host: "karpathy",
            model: "winner-empty-trace",
            offset: Duration::minutes(10),
            ids: [Some("launch-tie-null"), None, None, None],
            trace_id: Some(""),
            provider: Anthropic,
            caller: "claude",
            billing_mode: Api,
            cost_usd: 0.5,
        },
        // Group 2: same timestamp; "abcd" beats prefix "abc" under COLLATE "C" ('d' > chr(31)).
        ParityRow {
            id: u128::MAX - 2,
            host: "macbook",
            model: "loser-abc",
            offset: Duration::minutes(9),
            ids: [Some("launch-tie-prefix"), None, None, None],
            trace_id: Some("abc"),
            provider: Openai,
            caller: "codex",
            billing_mode: Api,
            cost_usd: 0.5,
        },
        ParityRow {
            id: 2,
            host: "macbook",
            model: "winner-abcd",
            offset: Duration::minutes(9),
            ids: [Some("launch-tie-prefix"), None, None, None],
            trace_id: Some("abcd"),
            provider: Openai,
            caller: "codex",
            billing_mode: Subscription,
            cost_usd: 0.75,
        },
        // Group 3: same timestamp; lexicographically larger trace_id wins.
        ParityRow {
            id: u128::MAX - 3,
            host: "karpathy",
            model: "loser-trace-a",
            offset: Duration::minutes(8),
            ids: [Some("launch-tie-lex"), Some("ak-lex"), None, None],
            trace_id: Some("trace-a"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 0.25,
        },
        ParityRow {
            id: 3,
            host: "karpathy",
            model: "winner-trace-b",
            offset: Duration::minutes(8),
            ids: [Some("launch-tie-lex"), Some("ak-lex"), None, None],
            trace_id: Some("trace-b"),
            provider: Anthropic,
            caller: "claude",
            billing_mode: Subscription,
            cost_usd: 0.25,
        },
        // Group 4: 1 microsecond difference beats trace_id and UUID ordering.
        ParityRow {
            id: u128::MAX - 4,
            host: "macbook",
            model: "loser-9us",
            offset: Duration::minutes(7) + Duration::microseconds(9),
            ids: [Some("launch-microsec"), None, None, None],
            trace_id: Some("zzzz"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 0.25,
        },
        ParityRow {
            id: 4,
            host: "macbook",
            model: "winner-10us",
            offset: Duration::minutes(7) + Duration::microseconds(10),
            ids: [Some("launch-microsec"), None, None, None],
            trace_id: None,
            provider: Openai,
            caller: "codex",
            billing_mode: Api,
            cost_usd: 0.25,
        },
        // Group 5: COALESCE prefers latest non-null values over older larger values, falling back on NULL.
        ParityRow {
            id: 50,
            host: "macbook",
            model: "older-coalesce",
            offset: Duration::minutes(5),
            ids: [
                Some("launch-coalesce"),
                Some("ak-zzz"),
                Some("sess-zzz"),
                Some("term-zzz"),
            ],
            trace_id: Some("trace-1"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 0.5,
        },
        ParityRow {
            id: 51,
            host: "macbook",
            model: "newer-coalesce",
            offset: Duration::minutes(6),
            ids: [
                Some("launch-coalesce"),
                Some("ak-aaa"),
                None,
                Some("term-aaa"),
            ],
            trace_id: Some("trace-2"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 0.5,
        },
        // Group 6: agent_key group with partial fallback and chr(31) inside trace_id.
        ParityRow {
            id: 60,
            host: "karpathy",
            model: "agent-old",
            offset: Duration::minutes(3),
            ids: [
                None,
                Some("agent-only"),
                Some("sess-from-old"),
                Some("t-old"),
            ],
            trace_id: Some("trace-plain"),
            provider: Anthropic,
            caller: "claude",
            billing_mode: Subscription,
            cost_usd: 0.25,
        },
        ParityRow {
            id: 61,
            host: "karpathy",
            model: "agent-new",
            offset: Duration::minutes(4),
            ids: [None, Some("agent-only"), None, Some("t-new")],
            trace_id: Some("part1\x1fpart2"),
            provider: Anthropic,
            caller: "claude",
            billing_mode: Subscription,
            cost_usd: 0.75,
        },
        // Group 7: session_id-only group at exact `since` boundary (included).
        ParityRow {
            id: 70,
            host: "macbook",
            model: "boundary-session",
            offset: Duration::zero(),
            ids: [None, None, Some("sess-boundary"), None],
            trace_id: Some("trace-boundary"),
            provider: Openai,
            caller: "codex",
            billing_mode: Api,
            cost_usd: 1.0,
        },
        // Group 8: terminal-only group.
        ParityRow {
            id: 80,
            host: "karpathy",
            model: "terminal-model",
            offset: Duration::minutes(2),
            ids: [None, None, None, Some("t99")],
            trace_id: Some("trace-term"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 0.5,
        },
        // Excluded: 1us before `since`, and unattributed turn.
        ParityRow {
            id: 90,
            host: "macbook",
            model: "too-old",
            offset: -Duration::microseconds(1),
            ids: [Some("launch-before-since"), None, None, None],
            trace_id: Some("trace-old"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 9.0,
        },
        ParityRow {
            id: 91,
            host: "macbook",
            model: "unattributed",
            offset: Duration::minutes(11),
            ids: [None, None, None, None],
            trace_id: Some("trace-unattributed"),
            provider: Google,
            caller: "antigravity",
            billing_mode: Subscription,
            cost_usd: 9.0,
        },
    ];
    rows.into_iter().map(|r| parity_event(base, r)).collect()
}

pub(super) fn parity_queries(base: DateTime<Utc>) -> Vec<(&'static str, SessionUsageQuery)> {
    let mut host_only = SessionUsageQuery::with_since(base);
    host_only.host = Some("karpathy".to_owned());
    let mut by_launch = SessionUsageQuery::with_since(base);
    by_launch.launch_ids = vec!["launch-tie-prefix".to_owned(), "launch-coalesce".to_owned()];
    let mut by_agent = SessionUsageQuery::with_since(base);
    by_agent.agent_keys = vec!["agent-only".to_owned()];
    let mut by_session = SessionUsageQuery::with_since(base);
    by_session.session_ids = vec!["sess-boundary".to_owned()];
    let mut combined = SessionUsageQuery::with_since(base);
    combined.host = Some("macbook".to_owned());
    combined.launch_ids = vec!["launch-tie-prefix".to_owned()];
    combined.agent_keys = vec!["ak-aaa".to_owned()];
    combined.session_ids = vec!["sess-boundary".to_owned()];
    let mut limited = SessionUsageQuery::with_since(base);
    limited.limit = 3;

    vec![
        ("all", SessionUsageQuery::with_since(base)),
        ("host_only", host_only),
        ("by_launch", by_launch),
        ("by_agent", by_agent),
        ("by_session", by_session),
        ("combined_host_and_identities", combined),
        ("limited_top_3", limited),
        (
            "empty_future",
            SessionUsageQuery::with_since(base + Duration::hours(1)),
        ),
    ]
}

#[test]
fn memory_store_session_usage_tie_breaks_in_either_insertion_order() {
    let base = DateTime::from_timestamp(1_798_600_000, 0).unwrap_or_else(Utc::now);
    let forward = parity_fixture_events(base);
    let mut reversed = forward.clone();
    reversed.reverse();

    for (label, query) in parity_queries(base) {
        let fwd = summarize_session_usage_mem(&forward, query.clone());
        let rev = summarize_session_usage_mem(&reversed, query);
        assert_eq!(fwd, rev, "insertion-order mismatch for query '{label}'");
    }

    let fwd = summarize_session_usage_mem(&forward, SessionUsageQuery::with_since(base));
    assert_eq!(fwd.len(), 8);
    assert_eq!(fwd[0].latest_model, "winner-empty-trace");
    assert_eq!(fwd[0].last_trace_id.as_deref(), Some(""));
    assert_eq!(fwd[0].agent_key.as_deref(), Some("ak-tie-null"));
    assert_eq!(fwd[0].session_id.as_deref(), Some("sess-tie-null"));
    assert_eq!(fwd[0].hc_terminal.as_deref(), Some("t-null"));
    assert_eq!(fwd[1].latest_model, "winner-abcd");
    assert_eq!(fwd[2].latest_model, "winner-trace-b");
    assert_eq!(fwd[3].latest_model, "winner-10us");
    assert_eq!(fwd[3].last_trace_id, None);
    assert_eq!(fwd[4].agent_key.as_deref(), Some("ak-aaa"));
    assert_eq!(fwd[4].session_id.as_deref(), Some("sess-zzz"));
    assert_eq!(fwd[4].hc_terminal.as_deref(), Some("term-aaa"));
}

#[test]
fn summarize_session_usage_sql_uses_single_pass_aggregate_without_filtered_cte() {
    let base = DateTime::from_timestamp(1_798_600_000, 0).unwrap_or_else(Utc::now);
    let mut query = SessionUsageQuery::with_since(base);
    query.host = Some("macbook".to_owned());
    query.launch_ids = vec!["launch-1".to_owned()];

    let mut builder: QueryBuilder<Postgres> = QueryBuilder::new("");
    push_summarize_session_usage_query(&mut builder, &query);
    let sql_str = builder.sql();
    let sql = sql_str.as_str();

    assert!(sql.contains("WITH aggregated AS ("), "{sql}");
    assert!(!sql.contains("WITH filtered AS"), "{sql}");
    assert!(!sql.contains("DISTINCT ON"), "{sql}");
    assert!(sql.contains("COLLATE \"C\""), "{sql}");
    assert!(sql.contains("right("), "{sql}");
    assert!(sql.contains(")::uuid AS latest_id"), "{sql}");
    assert!(
        sql.contains("JOIN spend_events l ON l.id = a.latest_id"),
        "{sql}"
    );
    assert!(sql.contains("AND host = "), "{sql}");
    assert!(sql.contains("launch_id = ANY("), "{sql}");
    assert_eq!(sql.matches("FROM counted_spend").count(), 1, "{sql}");
}
