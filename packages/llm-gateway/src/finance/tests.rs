use super::backfill::{BackfillReport, BackfillRequest};
use super::*;
use crate::admin::tests::test_catalog;
use crate::anthropic_batch::test_store::IsolatedSchema;
use crate::types::{BudgetPeriod, CreateVirtualKeyInput, GatewayStore, limits::LimitStore};

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

mod billing_mode;
mod duplicates;

pub(super) struct Fixture {
    pub(super) schema: IsolatedSchema,
    pub(super) finance: Finance,
}

impl Fixture {
    pub(super) async fn create() -> TestResult<Self> {
        let schema = IsolatedSchema::create().await?;
        let pool = schema.replica().await?.pool().clone();
        let finance = Finance::new(pool.clone(), pool, test_catalog()?);
        Ok(Self { schema, finance })
    }

    fn store(&self) -> &PostgresStore {
        &self.finance.store
    }

    /// Insert a turn by a gpt-6.1-sol caller, replacing the given columns.
    async fn turn(&self, at: &str, columns: Value) -> TestResult<Uuid> {
        let id = Uuid::new_v4();
        let mut row = json!({
            "id": id, "caller": "c", "host": "h", "billing_mode": "api", "provider": "openai",
            "model": "gpt-6.1-sol", "cost_usd": 0.0, "status_code": 200, "duration_ms": 1,
            "input_tokens": 100_000, "cached_input_tokens": 0, "cache_read_tokens": 0,
            "cache_write_tokens": 0, "output_tokens": 10_000, "reasoning_tokens": 0,
            "cache_write_5m_tokens": 0, "cache_write_1h_tokens": 0, "audio_input_tokens": 0,
            "cached_audio_input_tokens": 0, "audio_output_tokens": 0, "web_search_requests": 0,
            "complimentary_discount_usd": 0, "fallback_count": 0, "cost_basis": "unknown",
            "created_at": at
        });
        if let (Some(row), Some(columns)) = (row.as_object_mut(), columns.as_object()) {
            row.extend(columns.clone());
        }
        sqlx::query(
            "INSERT INTO spend_events \
             SELECT * FROM jsonb_populate_record(NULL::spend_events, $1)",
        )
        .bind(row)
        .execute(self.store().pool())
        .await?;
        Ok(id)
    }

    async fn price(&self, id: Uuid) -> TestResult<(f64, String)> {
        let query = "SELECT cost_usd, cost_basis FROM spend_events WHERE id = $1";
        let row = sqlx::query_as(query).bind(id);
        Ok(row.fetch_one(self.store().pool()).await?)
    }
}

fn day(text: &str) -> TestResult<NaiveDate> {
    Ok(text.parse()?)
}

fn close(left: f64, right: f64) {
    assert!((left - right).abs() < 1e-9, "{left} is not {right}");
}

#[tokio::test]
async fn postgres_summary_applies_credit_to_bills_and_keeps_estimates_out_of_cash() -> TestResult {
    let fixture = Fixture::create().await?;
    let finance = &fixture.finance;
    let priced = |usd: f64| json!({"cost_usd": usd, "cost_basis": "catalog"});
    // OpenAI billed $230 where the gateway recorded $30. A day without a bill counts as recorded.
    fixture.turn("2026-12-02T12:00:00Z", priced(30.0)).await?;
    fixture.turn("2026-12-20T12:00:00Z", priced(5.0)).await?;
    let estimate = json!({
        "billing_mode": "subscription", "cost_usd": 400.0, "cost_basis": "api_equivalent"
    });
    fixture.turn("2026-12-03T00:00:00Z", estimate).await?;
    let bill = |usd: f64| {
        json!({"provider": "openai", "rows": [{
            "day": "2026-12-02", "account_id": "p1", "account_name": "Gateway",
            "account_status": "active", "billed_usd": usd, "incentivized_savings_usd": 7.0,
            "is_complete": true, "incentivized_flagship_tokens": 10
        }]})
    };
    // Reporting a day again replaces it.
    let record = async |row| finance.record_billing(&row).await;
    for usd in [1.0, 230.0] {
        record(serde_json::from_value(bill(usd))?).await?;
    }
    // Older provisional reports inform estimated costs but stay out of reconciled
    // totals. Today's partial report does not override the gateway's measured usage.
    let partial = |day: &str, account: &str, is_complete: bool| {
        json!({
            "day": day, "account_id": account, "account_name": account,
            "account_status": "active", "billed_usd": 0.01, "is_complete": is_complete,
            "incentivized_savings_usd": 3.0, "incentivized_flagship_tokens": 250_000
        })
    };
    let rows = [
        partial("2026-12-20", "p1", true),
        partial("2026-12-20", "p2", false),
        partial("2026-12-23", "p1", false),
    ];
    let report = json!({"provider": "openai", "rows": rows});
    record(serde_json::from_value(report)?).await?;
    let today = Utc::now().date_naive().to_string();
    let early = json!({"provider": "openai", "rows": [partial(&today, "p1", true)]});
    let refused = record(serde_json::from_value(early)?).await;
    assert!(matches!(refused, Err(GatewayError::BadRequest(_))));

    // Remove the grants for the current date, which the report made as well.
    sqlx::query("DELETE FROM provider_credit_grants")
        .execute(fixture.store().pool())
        .await?;

    let now: DateTime<Utc> = "2026-12-23T12:00:00Z".parse()?;
    let span = DaySpan::new(day("2026-12-01")?, day("2026-12-23")?)?;
    let summary = finance.summary(span, now).await?;
    let openai = summary
        .providers
        .iter()
        .find(|entry| entry.provider == "openai")
        .ok_or("no OpenAI position")?;
    let position = &openai.position;
    close(position.gateway_api_usd, 35.0);
    assert_eq!(position.provider_billed_usd, Some(230.0));
    assert_eq!(position.reconciliation_delta_usd, Some(200.0));
    close(position.complimentary_savings_usd, 7.0);
    close(position.included_credit_applied_usd, 200.0);
    close(position.included_credit_remaining_usd, 0.0);
    close(position.net_cash_api_usd, 30.02);
    let reported = position.provider_reported_usd.ok_or("no provider report")?;
    close(reported, 0.03);
    close(position.subscription_api_equiv_usd, 400.0);
    let free = json!(openai.complimentary_today);
    assert_eq!(free["flagship_tokens"], 250_000);
    let month_fraction = 23.0 / (365.25 / 12.0);
    close(position.subscription_fee_usd, 200.0 * month_fraction);
    let roi = position.subscription_roi_multiplier.ok_or("missing ROI")?;
    assert!(roi > 2.0);
    // Fees: three at $200, Grok at $30 and Muse at $15.
    close(summary.total.subscription_fee_usd, 645.0 * month_fraction);

    // Google keeps unused credit for twelve months; the others start over.
    let next: DateTime<Utc> = "2027-01-02T00:00:00Z".parse()?;
    let span = DaySpan::new(day("2027-01-01")?, day("2027-01-02")?)?;
    for _ in 0..2 {
        let summary = finance.summary(span, next).await?;
        let left = |name: &str| {
            summary
                .providers
                .iter()
                .find(|entry| entry.provider == name)
                .map(|entry| entry.position.included_credit_remaining_usd)
        };
        assert_eq!(left("google"), Some(200.0));
        assert_eq!(left("anthropic"), Some(200.0));
        assert_eq!(left("xai"), Some(0.0));
    }
    let grants = finance.grants().await?;
    assert_eq!(grants.len(), 5);
    let dates = grants
        .iter()
        .map(|g| (g.provider, g.granted_at.date_naive()))
        .collect::<Vec<_>>();
    assert!(dates.contains(&(Provider::Openai, day("2026-12-26")?)));
    assert!(dates.contains(&(Provider::Openai, day("2026-11-26")?)));
    assert!(dates.contains(&(Provider::Anthropic, day("2026-12-20")?)));
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_daily_positions_add_up_to_the_summary() -> TestResult {
    let fixture = Fixture::create().await?;
    let finance = &fixture.finance;
    let turns = [
        // Before the window, but it uses up part of the credit.
        ("2026-12-02T12:00:00Z", "openai", "api", 150.0),
        ("2026-12-10T12:00:00Z", "openai", "api", 30.0),
        ("2026-12-11T00:00:00Z", "openai", "api", 40.0),
        ("2026-12-11T12:00:00Z", "google", "api", 7.0),
        ("2026-12-12T12:00:00Z", "openai", "api", 5.0),
        ("2026-12-12T12:00:00Z", "anthropic", "subscription", 90.0),
        ("2026-12-14T00:00:00Z", "openai", "api", 1000.0),
    ];
    for (at, provider, mode, usd) in turns {
        let columns = json!({"provider": provider, "billing_mode": mode, "cost_usd": usd,
                             "cost_basis": "catalog"});
        fixture.turn(at, columns).await?;
    }
    let bill = |day: &str, usd: f64, is_complete: bool| {
        json!({"day": day, "account_id": "p", "account_name": "p", "account_status": "active",
               "billed_usd": usd, "is_complete": is_complete})
    };
    // A complete bill, a partial one, and a refund on a day without turns.
    let rows = [
        bill("2026-12-10", 60.0, true),
        bill("2026-12-12", 2.0, false),
        bill("2026-12-13", -3.0, true),
    ];
    let report = json!({"provider": "openai", "rows": rows});
    finance
        .record_billing(&serde_json::from_value(report)?)
        .await?;
    sqlx::query("DELETE FROM provider_credit_grants")
        .execute(fixture.store().pool())
        .await?;

    let now: DateTime<Utc> = "2026-12-23T12:00:00Z".parse()?;
    let span = DaySpan::new(day("2026-12-10")?, day("2026-12-13")?)?;
    let days = finance.daily(span, now).await?;
    let summary = finance.summary(span, now).await?;
    let order: Vec<_> = days
        .iter()
        .map(|row| (row.day.to_string(), row.provider.as_str()))
        .collect();
    let expected = [
        ("2026-12-10", "openai"),
        ("2026-12-11", "google"),
        ("2026-12-11", "openai"),
        ("2026-12-12", "anthropic"),
        ("2026-12-12", "openai"),
        ("2026-12-13", "openai"),
    ];
    assert_eq!(order, expected.map(|(day, name)| (day.to_owned(), name)));
    // $200 of credit less $150: the billed $60 leaves $10 to pay.
    let first = &days[0];
    assert_eq!(first.provider_billed_usd, Some(60.0));
    assert!(first.is_complete);
    close(first.gateway_api_usd, 30.0);
    close(first.included_credit_applied_usd, 50.0);
    close(first.net_cash_api_usd, 10.0);
    let partial = &days[4];
    assert_eq!(json!(partial)["provider_billed_usd"], Value::Null);
    assert!(!partial.is_complete);
    close(partial.gateway_api_usd, 5.0);
    close(partial.net_cash_api_usd, 2.0);
    close(days[5].net_cash_api_usd, -3.0);

    let check = |position: &summary::Position, rows: Vec<&summary::DailyPosition>| {
        let sum = |value: fn(&summary::DailyPosition) -> f64| rows.iter().map(|r| value(r)).sum();
        close(position.gateway_api_usd, sum(|r| r.gateway_api_usd));
        close(
            position.included_credit_applied_usd,
            sum(|r| r.included_credit_applied_usd),
        );
        close(position.net_cash_api_usd, sum(|r| r.net_cash_api_usd));
        let billed: Vec<f64> = rows.iter().filter_map(|r| r.provider_billed_usd).collect();
        assert_eq!(position.provider_billed_usd.is_some(), !billed.is_empty());
        close(
            position.provider_billed_usd.unwrap_or_default(),
            billed.iter().sum(),
        );
    };
    check(&summary.total, days.iter().collect());
    for entry in &summary.providers {
        let own = days.iter().filter(|row| row.provider == entry.provider);
        check(&entry.position, own.collect());
    }
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_plans_and_grants_are_checked_and_logged() -> TestResult {
    let fixture = Fixture::create().await?;
    let finance = &fixture.finance;
    let patch = |body: Value| serde_json::from_value::<PlanPatch>(body);
    let plan = finance
        .update_plan(
            Provider::Google,
            patch(json!({"billing_cycle_day": 15, "credit_ttl_months": null}))?,
        )
        .await?;
    assert_eq!((plan.billing_cycle_day, plan.credit_ttl_months), (15, None));
    close(plan.monthly_fee_usd, 200.0);
    for refused in [
        json!({"billing_cycle_day": 31}),
        json!({"monthly_fee_usd": -1.0}),
        json!({"credit_ttl_months": 0}),
    ] {
        let outcome = finance
            .update_plan(Provider::Google, patch(refused.clone())?)
            .await;
        assert!(
            matches!(outcome, Err(GatewayError::BadRequest(_))),
            "{refused}"
        );
    }
    let grant = |body: Value| serde_json::from_value::<NewGrant>(body);
    let prepaid = grant(json!({"provider": "xai", "grant_type": "prepaid", "amount_usd": 25.0}))?;
    let saved = finance.add_grant(prepaid).await?;
    let monthly =
        grant(json!({"provider": "xai", "grant_type": "monthly_subscription", "amount_usd": 1.0}))?;
    assert!(finance.add_grant(monthly).await.is_err());
    finance.delete_grant(saved.id).await?;
    assert!(finance.delete_grant(saved.id).await.is_err());
    let logged: Vec<String> = sqlx::query_scalar(
        "SELECT resource_type || ' ' || action FROM policy_audit_log \
         WHERE actor <> 'unattributed' ORDER BY created_at",
    )
    .fetch_all(fixture.store().pool())
    .await?;
    assert_eq!(
        logged,
        [
            "subscription_plan update",
            "credit_grant create",
            "credit_grant delete"
        ]
    );
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_backfill_reports_first_and_never_changes_a_priced_turn() -> TestResult {
    let fixture = Fixture::create().await?;
    let store = fixture.store();
    let input = CreateVirtualKeyInput {
        name: "svc".to_owned(),
        ..CreateVirtualKeyInput::default()
    };
    let key = store
        .create_virtual_key(input, "gw_a".to_owned(), "hash".to_owned())
        .await?;
    store
        .upsert_budget(key.id, BudgetPeriod::Daily, None, 0.25)
        .await?;
    store
        .upsert_budget(key.id, BudgetPeriod::Monthly, None, 10.0)
        .await?;
    store
        .upsert_shared_budget(None, BudgetPeriod::Monthly, None, 10.0)
        .await?;

    // 100,000 input at $2 and 10,000 output at $10 per million: $0.30.
    let today = json!({"virtual_key_id": key.id, "trace_id": "t1"});
    let today = fixture.turn("2026-12-23T08:00:00Z", today).await?;
    let earlier =
        json!({"virtual_key_id": key.id, "cost_basis": null, "trace_id": "t2", "span_id": "b"});
    let earlier = fixture.turn("2026-12-02T08:00:00Z", earlier).await?;
    let priced = json!({"cost_usd": 9.0, "cost_basis": "recorded"});
    let priced = fixture.turn("2026-12-02T09:00:00Z", priced).await?;
    let mystery = fixture
        .turn("2026-12-02T10:00:00Z", json!({"model": "mystery-1"}))
        .await?;
    let failed = json!({"cost_basis": "not_applicable", "status_code": 500});
    let failed = fixture.turn("2026-12-02T11:00:00Z", failed).await?;
    // Its promotional price of $4 per million ended on 1 December.
    let dated = json!({"model": "gpt-5.6-sol", "output_tokens": 0});
    let before = fixture.turn("2026-11-30T23:59:59Z", dated.clone()).await?;
    let after = fixture.turn("2026-12-01T00:00:00Z", dated).await?;
    let image = json!({"provider": "google", "model": "gemini-2.5-flash-image"});
    fixture.turn("2026-12-02T12:00:00Z", image).await?;
    for (trace, span) in [("t1", "a"), ("t2", "a"), ("t2", "b")] {
        sqlx::query(
            "INSERT INTO trace_archive_index (trace_id, span_id, billing_mode, provider, model, \
             caller, host, archive_bucket, archive_key, sha256, compressed_bytes, \
             uncompressed_bytes, input_tokens, output_tokens, cost_basis) \
             VALUES ($1, $2, 'api', 'openai', 'gpt-6.1-sol', 'c', 'h', 'b', 'k', 'x', 1, 1, \
                     100000, 10000, 'unknown')",
        )
        .bind(trace)
        .bind(span)
        .execute(store.pool())
        .await?;
    }

    let now: DateTime<Utc> = "2026-12-23T12:00:00Z".parse()?;
    let run = async |body: Value| -> TestResult<BackfillReport> {
        let request: BackfillRequest = serde_json::from_value(body)?;
        Ok(fixture.finance.backfill_prices(&request, now).await?)
    };
    let dry = run(json!({})).await?;
    assert!(dry.dry_run);
    assert_eq!((dry.scanned, dry.priced), (6, 4));
    let unpriced: Vec<_> = dry
        .models
        .iter()
        .filter(|line| line.outcome != "priced")
        .map(|line| (line.model.as_str(), line.outcome, line.rows))
        .collect();
    assert_eq!(
        unpriced,
        [
            ("gemini-2.5-flash-image", "image counts are not stored", 1),
            ("mystery-1", "the catalog does not list this model", 1)
        ]
    );
    close(dry.api_usd, 1.5);
    let effects: Vec<_> = dry
        .budgets
        .iter()
        .map(|effect| {
            let cents = (effect.added_usd * 100.0).round();
            (
                effect.owner.as_str(),
                effect.period,
                cents,
                effect.newly_exceeded,
            )
        })
        .collect();
    assert!(
        effects.contains(&("svc", BudgetPeriod::Daily, 30.0, true)),
        "{effects:?}"
    );
    assert!(
        effects.contains(&("svc", BudgetPeriod::Monthly, 60.0, false)),
        "{effects:?}"
    );
    assert!(
        effects.contains(&("all providers", BudgetPeriod::Monthly, 110.0, true)),
        "{effects:?}"
    );
    assert_eq!(fixture.price(today).await?, (0.0, "unknown".to_owned()));

    // One row at a time, so that the cursor has to get past the turns that stay unpriced.
    let mut next = Value::Null;
    let mut saved = 0;
    loop {
        let page = run(json!({"dry_run": false, "limit": 1, "after": next})).await?;
        saved += page.priced;
        let Some(position) = page.next else {
            break;
        };
        next = json!(position);
    }
    assert_eq!(saved, 4);
    close(fixture.price(before).await?.0, 0.4);
    close(fixture.price(after).await?.0, 0.5);
    for id in [today, earlier] {
        let (usd, basis) = fixture.price(id).await?;
        close(usd, 0.3);
        assert_eq!(basis, "catalog");
    }
    assert_eq!(fixture.price(priced).await?, (9.0, "recorded".to_owned()));
    assert_eq!(fixture.price(mystery).await?, (0.0, "unknown".to_owned()));
    assert_eq!(
        fixture.price(failed).await?,
        (0.0, "not_applicable".to_owned())
    );
    let traces: Vec<(String, f64)> = sqlx::query_as(
        "SELECT trace_id || span_id, cost_usd FROM trace_archive_index \
         WHERE cost_basis <> 'unknown' ORDER BY 1",
    )
    .fetch_all(store.pool())
    .await?;
    // A turn without a span is matched to a trace with one, and a turn with a span to that span.
    let spans: Vec<_> = traces.iter().map(|(span, _)| span.as_str()).collect();
    assert_eq!(spans, ["t1a", "t2b"]);
    for (_, usd) in traces {
        close(usd, 0.3);
    }
    let again = run(json!({"dry_run": false})).await?;
    assert_eq!((again.scanned, again.priced), (2, 0));
    fixture.schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_backfill_uses_the_batch_rate_and_leaves_out_what_it_cannot_know() -> TestResult {
    let fixture = Fixture::create().await?;
    let at = "2026-12-02T08:00:00Z";
    let claude = json!({"provider": "anthropic", "model": "claude-haiku-4-5"});
    let standard = fixture.turn(at, claude.clone()).await?;
    let mut batch = claude;
    batch["service_tier"] = json!("batch");
    let batch = fixture.turn(at, batch).await?;
    // Creating an OpenAI batch names no model and reports no usage.
    let created = json!({"model": "unknown", "input_tokens": 0, "output_tokens": 0});
    fixture.turn(at, created).await?;
    let request: BackfillRequest = serde_json::from_value(json!({"dry_run": false}))?;
    let report = fixture
        .finance
        .backfill_prices(&request, "2026-12-23T12:00:00Z".parse()?)
        .await?;
    assert_eq!((report.scanned, report.priced), (3, 2));
    let skipped = report.models.iter().find(|line| line.outcome != "priced");
    assert_eq!(
        skipped.map(|line| (line.model.as_str(), line.outcome)),
        Some(("unknown", "no usage is stored"))
    );
    let full = fixture.price(standard).await?.0;
    assert!(full > 0.0);
    close(fixture.price(batch).await?.0, full / 2.0);
    fixture.schema.drop().await?;
    Ok(())
}
