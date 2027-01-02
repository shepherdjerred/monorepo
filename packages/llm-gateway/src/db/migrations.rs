use crate::types::GatewayError;
use sqlx::migrate::{Migration, MigrationSource, MigrationType, Migrator};
use sqlx::{PgPool, SqlStr};
use std::borrow::Cow;
use std::future::Future;
use std::pin::Pin;

/// Apply this release's embedded migrations.
///
/// Migrations are additive, so a pod on the previous release must still start after a newer release
/// has migrated the database: during a rolling deploy, or after a rollback. Checksums of the
/// migrations this release does know are still verified.
pub(super) async fn run(pool: &PgPool) -> Result<(), GatewayError> {
    let mut migrator = Migrator::new(EmbeddedMigrations)
        .await
        .map_err(|err| GatewayError::Storage(format!("postgres migrator init failed: {err}")))?;
    migrator.set_ignore_missing(true);
    migrator
        .run(pool)
        .await
        .map_err(|err| GatewayError::Storage(format!("postgres migration failed: {err}")))
}

/// Leave the database as an earlier release had it.
#[cfg(all(test, feature = "postgres-tests"))]
pub(super) async fn run_through(
    pool: &PgPool,
    last_version: i64,
) -> Result<(), sqlx::migrate::MigrateError> {
    let mut migrator = Migrator::new(EmbeddedMigrations).await?;
    migrator
        .migrations
        .to_mut()
        .retain(|migration| migration.version <= last_version);
    migrator.run(pool).await
}

#[derive(Debug)]
struct EmbeddedMigrations;

#[cfg(all(test, feature = "postgres-tests"))]
#[tokio::test]
async fn postgres_credit_migration_repairs_only_default_synthetic_grants()
-> Result<(), Box<dyn std::error::Error>> {
    let schema = crate::anthropic_batch::test_store::IsolatedSchema::create().await?;
    let pool = schema.pool().await?;
    run_through(&pool, 24).await?;
    sqlx::query(
        "INSERT INTO provider_credit_grants
        (id,provider,grant_type,amount_usd,granted_at) VALUES
        (gen_random_uuid(),'openai','monthly_subscription',10,'2025-01-01T00:00Z'),
        (gen_random_uuid(),'openai','monthly_subscription',11,'2025-02-01T00:00Z'),
        (gen_random_uuid(),'openai','monthly_subscription',12,'2025-01-26T00:00Z'),
        (gen_random_uuid(),'openai','prepaid',15,'2025-01-01T00:00Z'),
        (gen_random_uuid(),'google','monthly_subscription',20,'2025-01-01T00:00Z')",
    )
    .execute(&pool)
    .await?;
    run(&pool).await?;
    let rows: Vec<(i32, String)> = sqlx::query_as(
        "SELECT amount_usd::int, to_char(granted_at AT TIME ZONE 'UTC','YYYY-MM-DD')
         FROM provider_credit_grants ORDER BY amount_usd",
    )
    .fetch_all(&pool)
    .await?;
    assert_eq!(
        rows,
        [
            (10, "2024-12-26".to_owned()),
            (12, "2025-01-26".to_owned()),
            (15, "2025-01-01".to_owned()),
            (20, "2025-01-01".to_owned()),
        ]
    );
    pool.close().await;
    schema.drop().await?;
    Ok(())
}

impl MigrationSource<'static> for EmbeddedMigrations {
    fn resolve(
        self,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<Migration>, Box<dyn std::error::Error + Send + Sync>>>
                + Send,
        >,
    > {
        Box::pin(async move {
            Ok([
                (1, "init", include_str!("../../migrations/0001_init.sql")),
                (
                    2,
                    "agent_attribution",
                    include_str!("../../migrations/0002_agent_attribution.sql"),
                ),
                (
                    3,
                    "cost basis",
                    include_str!("../../migrations/0003_cost_basis.sql"),
                ),
                (
                    4,
                    "anthropic_batches",
                    include_str!("../../migrations/0004_anthropic_batches.sql"),
                ),
                (
                    5,
                    "anthropic_batch_reconciliation",
                    include_str!("../../migrations/0005_anthropic_batch_reconciliation.sql"),
                ),
                (
                    6,
                    "spend_event_details",
                    include_str!("../../migrations/0006_spend_event_details.sql"),
                ),
                (
                    7,
                    "validate_spend_event_cost_basis",
                    include_str!("../../migrations/0007_validate_spend_event_cost_basis.sql"),
                ),
                (
                    8,
                    "shared_limits",
                    include_str!("../../migrations/0008_shared_limits.sql"),
                ),
                (
                    9,
                    "api_spend_index",
                    include_str!("../../migrations/0009_api_spend_index.sql"),
                ),
                (
                    10,
                    "fallback_chains",
                    include_str!("../../migrations/0010_fallback_chains.sql"),
                ),
                (
                    11,
                    "admin_writes",
                    include_str!("../../migrations/0011_admin_writes.sql"),
                ),
                (
                    12,
                    "fleet_hosts",
                    include_str!("../../migrations/0012_fleet_hosts.sql"),
                ),
                (
                    13,
                    "spend_trace_index",
                    include_str!("../../migrations/0013_spend_trace_index.sql"),
                ),
                (
                    14,
                    "finance",
                    include_str!("../../migrations/0014_finance.sql"),
                ),
                (
                    15,
                    "unpriced_spend_index",
                    include_str!("../../migrations/0015_unpriced_spend_index.sql"),
                ),
                (
                    16,
                    "connect_passthrough",
                    include_str!("../../migrations/0016_connect_passthrough.sql"),
                ),
                (
                    17,
                    "spend_span",
                    include_str!("../../migrations/0017_spend_span.sql"),
                ),
                (
                    18,
                    "spend_daily_totals",
                    include_str!("../../migrations/0018_spend_daily_totals.sql"),
                ),
                (
                    19,
                    "shared_budget_enforcement",
                    include_str!("../../migrations/0019_shared_budget_enforcement.sql"),
                ),
                (
                    20,
                    "balance_snapshots",
                    include_str!("../../migrations/0020_balance_snapshots.sql"),
                ),
                (
                    21,
                    "spend_corrections",
                    include_str!("../../migrations/0021_spend_corrections.sql"),
                ),
                (
                    22,
                    "validate_spend_corrections",
                    include_str!("../../migrations/0022_validate_spend_corrections.sql"),
                ),
                (
                    23,
                    "spend_estimates",
                    include_str!("../../migrations/0023_spend_estimates.sql"),
                ),
                (
                    24,
                    "grok_build_passthrough",
                    include_str!("../../migrations/0024_grok_build_passthrough.sql"),
                ),
                (
                    25,
                    "subscription_credit_cycles",
                    include_str!("../../migrations/0025_subscription_credit_cycles.sql"),
                ),
            ]
            .into_iter()
            .map(|(version, description, sql)| {
                Migration::new(
                    version,
                    Cow::Borrowed(description),
                    MigrationType::Simple,
                    SqlStr::from_static(sql),
                    false,
                )
            })
            .collect())
        })
    }
}
