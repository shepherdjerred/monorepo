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
