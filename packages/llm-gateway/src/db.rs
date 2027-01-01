use crate::db_usage::decode_col as column;
use crate::types::GatewayError;
use sqlx::PgPool;

mod admin;
mod aliases;
mod keys;
mod limits;
mod memory;
mod migrations;
mod pool;
mod postgres;
pub(crate) mod report_pool;
pub(crate) mod traces;

#[cfg(all(test, feature = "postgres-tests"))]
mod newer_migration_tests;

pub(crate) use memory::MemoryState;
pub use memory::MemoryStore;

/// PostgreSQL-backed implementation of [`crate::types::GatewayStore`] using runtime `sqlx` queries.
#[derive(Debug, Clone)]
pub struct PostgresStore {
    pool: PgPool,
}

impl PostgresStore {
    /// Wrap an existing `PgPool`.
    #[must_use]
    pub const fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Connect to PostgreSQL and run embedded schema migrations.
    pub async fn connect_and_migrate(database_url: &str) -> Result<Self, GatewayError> {
        let pool = pool::connect(database_url).await?;
        migrations::run(&pool).await?;
        Ok(Self { pool })
    }

    /// Access the underlying connection pool.
    #[must_use]
    pub const fn pool(&self) -> &PgPool {
        &self.pool
    }
}

pub(crate) fn map_sqlx_err(context: &str, err: sqlx::Error) -> GatewayError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return GatewayError::BadRequest(format!("{context}: duplicate record: {db_err}"));
        }
        if db_err.code().as_deref() == Some("23503") {
            return GatewayError::NotFound(format!(
                "{context}: referenced record missing: {db_err}"
            ));
        }
    }
    GatewayError::Storage(format!("{context}: {err}"))
}

pub(crate) fn u64_to_i64(val: u64) -> i64 {
    i64::try_from(val).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests;
