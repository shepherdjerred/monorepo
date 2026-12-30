//! Migration 0023: what budgets count for turns whose cost is unknown.

use super::spend_totals::{TestResult, assert_totals_agree, budget_sums, create_key, unpriced};
use super::*;
use crate::admin::tests::test_catalog;
use crate::anthropic_batch::test_store::IsolatedSchema;
use crate::finance::Finance;
use crate::finance::backfill::BackfillRequest;
use crate::policy::{PolicyEngine, period_start_utc};
use crate::types::CostBasis;
use crate::types::admin::{AdminStore, BudgetOwner};
use serde_json::json;
use std::sync::Arc;

const MODEL: &str = "gpt-6.1-sol";

fn with_estimate(event: SpendEventRecord, usd: f64) -> SpendEventRecord {
    SpendEventRecord {
        details: SpendEventDetails {
            estimated_cost_usd: Some(usd),
            ..SpendEventDetails::default()
        },
        ..event
    }
}

/// The day's sums for the key, all providers and OpenAI, the same from totals and from turns.
async fn sums(store: &PostgresStore, key: Uuid) -> TestResult<Vec<f64>> {
    let from_totals = budget_sums(store.pool(), &[key], false).await?;
    assert_eq!(from_totals, budget_sums(store.pool(), &[key], true).await?);
    assert_totals_agree(store.pool()).await?;
    Ok(from_totals.into_iter().take(3).collect())
}

/// Budget checks of the previous release go on while a new one migrates.
#[tokio::test]
async fn postgres_estimates_migration_does_not_deadlock_with_a_budget_check() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let pool = schema.pool().await?;
    migrations::run_through(&pool, 22).await?;
    let waiting = async |count: i64| -> TestResult {
        let query = "SELECT COUNT(*) FROM pg_locks WHERE NOT granted \
                     AND relation IN ('spend_events'::regclass, 'counted_spend'::regclass)";
        while sqlx::query_scalar::<_, i64>(query).fetch_one(&pool).await? < count {
            tokio::task::yield_now().await;
        }
        Ok(())
    };

    // Something reads the turns, so the migration waits, and a budget check behind it.
    let mut read = pool.begin().await?;
    sqlx::raw_sql("LOCK TABLE spend_events IN ACCESS SHARE MODE")
        .execute(&mut *read)
        .await?;
    let migrating = pool.clone();
    let migration = tokio::spawn(async move { migrations::run_through(&migrating, 23).await });
    waiting(1).await?;
    let checking = pool.clone();
    let check = tokio::spawn(async move {
        let names_both = "SELECT (SELECT SUM(cost_usd) FROM counted_spend), \
                                 (SELECT SUM(cost_usd) FROM spend_daily_totals)";
        sqlx::query(names_both).execute(&checking).await
    });
    waiting(2).await?;
    read.commit().await?;
    migration.await??;
    check.await??;
    pool.close().await;
    Ok(schema.drop().await?)
}

#[tokio::test]
async fn postgres_an_estimate_counts_until_the_turn_has_a_price() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let key = create_key(&store).await?;
    let record = store
        .list_virtual_keys()
        .await?
        .into_iter()
        .find(|record| record.id == key)
        .ok_or("no key")?;
    let policy = PolicyEngine::new(Arc::new(store.clone()));
    let ask = async || {
        let asked = policy.evaluate_request(&record, Provider::Openai, Some(MODEL), 0);
        asked
            .await
            .map(|decision| decision.soft_limits_exceeded.len())
    };
    store
        .upsert_budget(key, BudgetPeriod::Daily, Some(1.0), 5.0)
        .await?;

    // Turns from before the migration have no estimate, so none of them counts.
    let old = unpriced(key, 0);
    store.record_spend(old.clone()).await?;
    assert_eq!(sums(&store, key).await?, [0.0, 0.0, 0.0]);
    assert_eq!(ask().await.map_err(|refused| refused.error)?, 0);

    let turn = with_estimate(unpriced(key, 0), 2.0);
    store.record_spend(turn.clone()).await?;
    assert_eq!(sums(&store, key).await?, [2.0, 2.0, 2.0]);
    // Over the soft limit, which only warns.
    assert_eq!(ask().await.map_err(|refused| refused.error)?, 1);
    // A turn that has its price counts with that alone.
    let priced = SpendEventRecord {
        cost_usd: 0.5,
        cost_basis: Some(CostBasis::Catalog),
        ..unpriced(key, 0)
    };
    store.record_spend(with_estimate(priced, 100.0)).await?;
    let without_use = SpendEventRecord {
        usage: NormalizedUsage::default(),
        ..unpriced(key, 0)
    };
    store.record_spend(with_estimate(without_use, 3.0)).await?;
    assert_eq!(sums(&store, key).await?, [5.5, 5.5, 5.5]);
    assert!(ask().await.is_err(), "the estimates reach the hard limit");
    let since = period_start_utc(BudgetPeriod::Daily, Utc::now());
    for owner in [
        BudgetOwner::VirtualKey(key),
        BudgetOwner::Provider(Provider::Openai),
        BudgetOwner::AllProviders,
    ] {
        let spend = store.budget_spend(owner, since).await?;
        assert_eq!((spend.spent_usd, spend.estimated_usd), (0.5, 5.0));
    }

    // The gateway estimates no turn that has usage. If one had both, its price would take the
    // place of the estimate, and a dry run says by how much that differs.
    let finance = Finance::new(store.pool().clone(), store.pool().clone(), test_catalog()?);
    let run = async |dry_run: bool| -> TestResult<_> {
        let request: BackfillRequest = serde_json::from_value(json!({"dry_run": dry_run}))?;
        Ok(finance.backfill_prices(&request, Utc::now()).await?)
    };
    let report = run(true).await?;
    let price = report.api_usd / 2.0;
    assert!(price > 0.0);
    let effect = report.budgets.first().ok_or("no budget")?;
    assert!((effect.added_usd - (2.0 * price - 2.0)).abs() < 1e-9);
    assert!((effect.debit_usd - 5.5).abs() < 1e-9);
    run(false).await?;
    // The turn whose use nobody reported keeps its estimate.
    let expected = 0.5 + 3.0 + 2.0 * price;
    for sum in sums(&store, key).await? {
        assert!((sum - expected).abs() < 1e-9, "{sum} is not {expected}");
    }
    assert!(ask().await.is_ok());
    let kept: Option<f64> =
        sqlx::query_scalar("SELECT estimated_cost_usd FROM spend_events WHERE id = $1")
            .bind(turn.id)
            .fetch_one(store.pool())
            .await?;
    assert_eq!(kept, Some(2.0), "it shows how good the estimate was");

    // What an operator does if an estimate is far too high.
    sqlx::query("UPDATE spend_events SET estimated_cost_usd = NULL WHERE cost_basis = 'unknown'")
        .execute(store.pool())
        .await?;
    let expected = 0.5 + 2.0 * price;
    assert!((sums(&store, key).await?[0] - expected).abs() < 1e-9);
    let nan = store.record_spend(with_estimate(unpriced(key, 0), f64::NAN));
    assert!(nan.await.is_err(), "it would spoil every sum");
    Ok(schema.drop().await?)
}
