//! Migration 0018: the daily totals that budgets read.

use super::*;
use crate::admin::tests::test_catalog;
use crate::anthropic_batch::ledger::{budget_debit_since, shared_debit_since};
use crate::anthropic_batch::test_store::IsolatedSchema;
use crate::db_ledger::change_many_totals;
use crate::finance::Finance;
use crate::finance::backfill::BackfillRequest;
use crate::policy::period_start_utc;
use crate::reports::Reports;
use crate::types::admin::AdminStore;
use chrono::Duration;
use futures_util::future::try_join_all;
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, PgPool};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

pub(super) type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

const MIGRATION: &str = include_str!("../../../migrations/0018_spend_daily_totals.sql");
const PROVIDERS: [&str; 3] = ["openai", "anthropic", "google"];

struct Turn {
    id: Uuid,
    key: Option<Uuid>,
    mode: &'static str,
    provider: &'static str,
    usd: f64,
    at: DateTime<Utc>,
}

/// The column list of replicas on an older release.
async fn insert(conn: &mut PgConnection, turn: &Turn) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO spend_events (id, virtual_key_id, caller, host, billing_mode, provider, \
         model, cost_usd, status_code, duration_ms, created_at) \
         VALUES ($1, $2, 'c', 'h', $3, $4, 'm', $5, 200, 1, $6) ON CONFLICT (id) DO NOTHING",
    )
    .bind(turn.id)
    .bind(turn.key)
    .bind(turn.mode)
    .bind(turn.provider)
    .bind(turn.usd)
    .bind(turn.at)
    .execute(conn)
    .await?;
    Ok(())
}

pub(super) async fn create_key(store: &PostgresStore) -> Result<Uuid, GatewayError> {
    let input = CreateVirtualKeyInput {
        name: Uuid::new_v4().to_string(),
        ..Default::default()
    };
    let hash = Uuid::new_v4().to_string();
    let key = store.create_virtual_key(input, "gw_t".to_owned(), hash);
    Ok(key.await?.id)
}

async fn check(pool: &PgPool) -> TestResult<Value> {
    let reports = Reports::new(pool.clone(), pool.clone(), test_catalog()?);
    Ok(reports.check_budget_totals().await?)
}

pub(super) async fn assert_totals_agree(pool: &PgPool) -> TestResult {
    let report = check(pool).await?;
    assert_eq!(report["different"], 0, "{report}");
    assert_eq!(report["examples"], json!([]));
    Ok(())
}

/// Every budget sum there is for `keys`, from the totals or from the turns.
pub(super) async fn budget_sums(
    pool: &PgPool,
    keys: &[Uuid],
    from_turns: bool,
) -> TestResult<Vec<f64>> {
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE budget_sums SET source = $1")
        .bind(if from_turns { "turns" } else { "totals" })
        .execute(&mut *tx)
        .await?;
    let mut sums = Vec::new();
    for period in [
        BudgetPeriod::Daily,
        BudgetPeriod::Weekly,
        BudgetPeriod::Monthly,
    ] {
        let since = period_start_utc(period, Utc::now());
        for key in keys {
            sums.push(budget_debit_since(&mut *tx, *key, since).await?);
        }
        for provider in [None, Some(Provider::Openai), Some(Provider::Anthropic)] {
            sums.push(shared_debit_since(&mut *tx, provider, since).await?);
        }
    }
    Ok(sums)
}

/// Repeatable pseudo-random choices (SplitMix64).
struct Dice(u64);

impl Dice {
    fn below(&mut self, limit: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        (mixed ^ (mixed >> 31)) % limit
    }

    fn pick<T: Copy>(&mut self, items: &[T]) -> Option<T> {
        let index = self.below(u64::try_from(items.len()).ok().filter(|count| *count > 0)?);
        items.get(usize::try_from(index).ok()?).copied()
    }

    fn turn(&mut self, keys: &[Uuid]) -> TestResult<Turn> {
        let key = self.pick(keys).filter(|_| self.below(4) > 0);
        Ok(Turn {
            id: Uuid::new_v4(),
            key,
            mode: self.pick(&["api", "subscription"]).ok_or("no mode")?,
            provider: self.pick(&PROVIDERS).ok_or("no provider")?,
            usd: f64::from(u32::try_from(self.below(9_999_999))?) / 1e7,
            at: Utc::now() - Duration::minutes(i64::try_from(self.below(50_000))?),
        })
    }
}

/// A few transactions of every kind of change to recorded spend. Some roll back.
async fn change_spend(pool: &PgPool, keys: &[Uuid], seed: u64) -> TestResult {
    let mut dice = Dice(seed);
    let mut conn = pool.acquire().await?;
    for _ in 0..12 {
        let mut tx = conn.begin().await?;
        change_many_totals(&mut tx).await?;
        for _ in 0..=dice.below(4) {
            let sql = match dice.below(12) {
                0 => "UPDATE spend_events SET cost_usd = cost_usd * 1.37 WHERE duration_ms = 1",
                1 => {
                    "UPDATE spend_events SET created_at = created_at - INTERVAL '9 hours' \
                     WHERE get_byte(uuid_send(id), 0) < 60"
                }
                2 => {
                    "UPDATE spend_events SET billing_mode = CASE billing_mode WHEN 'api' \
                     THEN 'subscription' ELSE 'api' END WHERE get_byte(uuid_send(id), 1) < 40"
                }
                3 => "DELETE FROM spend_events WHERE get_byte(uuid_send(id), 2) < 25",
                4 => {
                    "UPDATE spend_events turn SET duplicate_of = CASE WHEN duplicate_of IS NULL \
                     THEN (SELECT id FROM spend_events kept WHERE kept.id <> turn.id LIMIT 1) END \
                     WHERE virtual_key_id IS NULL AND get_byte(uuid_send(id), 3) < 80"
                }
                5 => {
                    "UPDATE spend_events SET cost_usd = 0, cost_basis = 'unknown', \
                       estimated_cost_usd = duration_ms * 0.0123 \
                     WHERE get_byte(uuid_send(id), 4) < 60"
                }
                6 => {
                    "UPDATE spend_events SET cost_usd = 0.031, cost_basis = 'catalog' \
                     WHERE cost_basis = 'unknown' AND get_byte(uuid_send(id), 5) < 90"
                }
                _ => {
                    let turn = dice.turn(keys)?;
                    insert(&mut tx, &turn).await?;
                    // The same turn again adds nothing.
                    insert(&mut tx, &turn).await?;
                    continue;
                }
            };
            sqlx::query(sql).execute(&mut *tx).await?;
        }
        if dice.below(4) == 0 {
            tx.rollback().await?;
        } else {
            tx.commit().await?;
        }
    }
    Ok(())
}

/// Turns recorded one at a time, which wait for nobody's turn.
async fn record_spend(pool: &PgPool, keys: &[Uuid], seed: u64) -> TestResult {
    let mut dice = Dice(!seed);
    let mut conn = pool.acquire().await?;
    for _ in 0..40 {
        insert(&mut conn, &dice.turn(keys)?).await?;
    }
    Ok(())
}

#[tokio::test]
async fn postgres_totals_follow_every_change_to_recorded_spend() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let pool = store.pool();
    let keys = [
        create_key(&store).await?,
        create_key(&store).await?,
        create_key(&store).await?,
    ];
    for round in 0..12 {
        tokio::try_join!(
            change_spend(pool, &keys, round * 2),
            change_spend(pool, &keys, round * 2 + 1),
            record_spend(pool, &keys, round)
        )?;
        assert_totals_agree(pool).await?;
        let from_totals = budget_sums(pool, &keys, false).await?;
        let from_turns = budget_sums(pool, &keys, true).await?;
        assert_eq!(from_totals, from_turns, "round {round}");
        assert!(from_totals.iter().any(|usd| *usd > 0.0));
    }
    Ok(schema.drop().await?)
}

#[tokio::test]
async fn postgres_spend_of_a_removed_key_still_counts_in_shared_budgets() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let pool = store.pool();
    let key = create_key(&store).await?;
    let mut conn = pool.acquire().await?;
    let turn = |key, mode, usd| Turn {
        id: Uuid::new_v4(),
        key,
        mode,
        provider: "openai",
        usd,
        at: Utc::now(),
    };
    insert(&mut conn, &turn(Some(key), "api", 2.0)).await?;
    insert(&mut conn, &turn(Some(key), "subscription", 5.0)).await?;
    insert(&mut conn, &turn(None, "api", 1.0)).await?;
    // Counts against no budget, so it has no total.
    insert(&mut conn, &turn(None, "subscription", 7.0)).await?;
    let sums = async || -> TestResult<(f64, f64)> {
        let since = period_start_utc(BudgetPeriod::Monthly, Utc::now());
        Ok((
            budget_debit_since(pool, key, since).await?,
            shared_debit_since(pool, Some(Provider::Openai), since).await?,
        ))
    };
    assert_eq!(sums().await?, (7.0, 3.0));
    assert_eq!(check(pool).await?["checked"], 3);

    // The admin API keeps the row of a deleted key, and a new name changes nothing.
    sqlx::query("UPDATE virtual_keys SET name = 'renamed' WHERE id = $1")
        .bind(key)
        .execute(pool)
        .await?;
    store.delete_virtual_key(key).await?;
    assert_eq!(sums().await?, (7.0, 3.0));

    // Deleting the row in SQL clears the key of its turns.
    sqlx::query("DELETE FROM virtual_keys WHERE id = $1")
        .bind(key)
        .execute(pool)
        .await?;
    assert_eq!(sums().await?, (0.0, 3.0));
    assert_totals_agree(pool).await?;

    sqlx::query("TRUNCATE spend_events CASCADE")
        .execute(pool)
        .await?;
    assert_eq!(sums().await?, (0.0, 0.0));
    assert_eq!(check(pool).await?["checked"], 0);
    drop(conn);
    Ok(schema.drop().await?)
}

#[tokio::test]
async fn postgres_a_wrong_total_is_reported_and_only_a_rebuild_corrects_it() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let pool = store.pool();
    let mut dice = Dice(7);
    for _ in 0..20 {
        let turn = dice.turn(&[])?;
        insert(&mut *pool.acquire().await?, &turn).await?;
    }
    let api = Turn {
        mode: "api",
        ..dice.turn(&[])?
    };
    insert(&mut *pool.acquire().await?, &api).await?;
    let correct = budget_sums(pool, &[], true).await?;
    for wrong in [
        "UPDATE spend_daily_totals SET cost_usd = cost_usd + 0.0000001",
        "UPDATE spend_daily_totals SET estimated_usd = estimated_usd + 0.0000001",
        "DELETE FROM spend_daily_totals",
        "INSERT INTO spend_daily_totals VALUES ('2020-01-01', 'api', 'openai', NULL, 1)",
    ] {
        sqlx::query(wrong).execute(pool).await?;
        for _ in 0..2 {
            let report = check(pool).await?;
            assert!(report["different"].as_i64() > Some(0), "{wrong}: {report}");
        }
        // Budgets can leave the totals aside until the cause is found.
        assert_eq!(budget_sums(pool, &[], true).await?, correct, "{wrong}");
        sqlx::query("SELECT rebuild_spend_daily_totals()")
            .execute(pool)
            .await?;
        assert_totals_agree(pool).await?;
    }
    Ok(schema.drop().await?)
}

/// Ten turns at $0.10 were 0.9999999999999999 as floating-point numbers, so an eleventh fit under a
/// limit of $1. They are exactly $1 now.
#[tokio::test]
async fn postgres_a_budget_reached_exactly_is_reached() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let key = create_key(&store).await?;
    let mut conn = store.pool().acquire().await?;
    for _ in 0..10 {
        let turn = Turn {
            id: Uuid::new_v4(),
            key: Some(key),
            mode: "api",
            provider: "openai",
            usd: 0.1,
            at: Utc::now(),
        };
        insert(&mut conn, &turn).await?;
    }
    let floats: f64 = sqlx::query_scalar("SELECT SUM(cost_usd) FROM spend_events")
        .fetch_one(&mut *conn)
        .await?;
    assert!(floats < 1.0);
    drop(conn);
    for from_turns in [false, true] {
        let sums = budget_sums(store.pool(), &[key], from_turns).await?;
        assert_eq!(sums.first(), Some(&1.0));
    }
    Ok(schema.drop().await?)
}

pub(super) fn unpriced(key: Uuid, minutes_ago: i64) -> SpendEventRecord {
    SpendEventRecord {
        id: Uuid::new_v4(),
        virtual_key_id: Some(key),
        caller: "c".to_owned(),
        host: "h".to_owned(),
        billing_mode: BillingMode::Api,
        provider: Provider::Openai.into(),
        model: "gpt-6.1-sol".to_owned(),
        usage: NormalizedUsage {
            input_tokens: 1000,
            ..NormalizedUsage::default()
        },
        cost_usd: 0.0,
        cost_basis: Some(crate::types::CostBasis::Unknown),
        status_code: 200,
        duration_ms: 1,
        created_at: Utc::now() - Duration::minutes(minutes_ago),
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
        session_id: None,
        trace_id: None,
        details: SpendEventDetails::default(),
    }
}

/// Recording, two live backfills and two bulk writers in opposite order change the same totals.
#[tokio::test]
async fn postgres_recording_backfill_and_bulk_writes_do_not_deadlock() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let pool = store.pool();
    let keys = [create_key(&store).await?, create_key(&store).await?];
    let days = |n: i64| (n % 5) * 24 * 60;
    let key = |n: i64| if n % 2 == 0 { keys[0] } else { keys[1] };
    for n in 0..600 {
        store.record_spend(unpriced(key(n), days(n))).await?;
    }
    let finance = Finance::new(pool.clone(), pool.clone(), test_catalog()?);
    let backfill = async || -> TestResult {
        for _ in 0..4 {
            let live: BackfillRequest = serde_json::from_value(json!({"dry_run": false}))?;
            finance.backfill_prices(&live, Utc::now()).await?;
        }
        Ok(())
    };
    let write_many = async |backwards: bool| -> TestResult {
        for _ in 0..4 {
            let mut rows: Vec<i64> = (0..40).collect();
            if backwards {
                rows.reverse();
            }
            let mut tx = pool.begin().await?;
            change_many_totals(&mut tx).await?;
            for n in rows {
                let turn = Turn {
                    id: Uuid::new_v4(),
                    key: Some(key(n)),
                    mode: "api",
                    provider: "openai",
                    usd: 0.01,
                    at: Utc::now() - Duration::minutes(days(n)),
                };
                insert(&mut tx, &turn).await?;
            }
            tx.commit().await?;
        }
        Ok(())
    };
    let record = async |offset: i64| -> TestResult {
        for n in 0..60 {
            let priced = SpendEventRecord {
                cost_usd: 0.02,
                cost_basis: Some(crate::types::CostBasis::Catalog),
                ..unpriced(key(n), days(n + offset))
            };
            store.record_spend(priced).await?;
        }
        Ok(())
    };
    tokio::try_join!(
        backfill(),
        backfill(),
        write_many(false),
        write_many(true),
        try_join_all((0..4).map(record))
    )?;
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spend_events WHERE cost_usd > 0")
        .fetch_one(pool)
        .await?;
    assert_eq!(rows, 600 + 2 * 4 * 40 + 4 * 60);
    assert_totals_agree(pool).await?;
    Ok(schema.drop().await?)
}

/// Replicas on the previous release keep recording while a new one migrates.
#[tokio::test]
async fn postgres_totals_migration_counts_spend_recorded_while_it_runs() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let pool = store.pool();
    sqlx::raw_sql(
        "DROP FUNCTION count_added_spend, count_removed_spend, count_changed_spend, \
           forget_spend CASCADE; \
         DROP FUNCTION rebuild_spend_daily_totals; DROP TABLE spend_daily_totals, budget_sums",
    )
    .execute(pool)
    .await?;
    let keys = [create_key(&store).await?];
    let done = AtomicBool::new(false);
    let started = AtomicUsize::new(0);
    let ready = tokio::sync::Notify::new();
    let recorder = async |seed: u64| -> TestResult<i64> {
        let mut dice = Dice(seed);
        let mut conn = pool.acquire().await?;
        let mut after = 0;
        let mut recorded = 0;
        while after < 5 {
            after += i32::from(done.load(Ordering::SeqCst));
            insert(&mut conn, &dice.turn(&keys)?).await?;
            recorded += 1;
            if recorded == 1 && started.fetch_add(1, Ordering::SeqCst) + 1 == 6 {
                ready.notify_one();
            }
        }
        Ok(recorded)
    };
    let migrate = async || -> TestResult {
        ready.notified().await;
        let mut tx = pool.begin().await?;
        sqlx::raw_sql(MIGRATION).execute(&mut *tx).await?;
        // Wait until a concurrent recorder blocks on the migration lock.
        for _ in 0..200 {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'",
            )
            .fetch_one(pool)
            .await?;
            if waiting > 0 {
                break;
            }
            tokio::task::yield_now().await;
        }
        tx.commit().await?;
        done.store(true, Ordering::SeqCst);
        Ok(())
    };
    let (recorded, ()) = tokio::try_join!(try_join_all((0..6).map(recorder)), migrate())?;
    // What migration 21 adds and the check reads.
    sqlx::query("ALTER TABLE spend_daily_totals ADD estimated_usd NUMERIC NOT NULL DEFAULT 0")
        .execute(pool)
        .await?;
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spend_events")
        .fetch_one(pool)
        .await?;
    assert_eq!(rows, recorded.iter().sum::<i64>());
    assert_totals_agree(pool).await?;
    Ok(schema.drop().await?)
}
