use sqlx::migrate::{Migration, MigrationSource, MigrationType};
use std::borrow::Cow;
use std::future::Future;
use std::pin::Pin;

#[derive(Debug)]
pub(super) struct EmbeddedMigrations;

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
            ]
            .into_iter()
            .map(|(version, description, sql)| {
                Migration::new(
                    version,
                    Cow::Borrowed(description),
                    MigrationType::Simple,
                    Cow::Borrowed(sql),
                    false,
                )
            })
            .collect())
        })
    }
}
