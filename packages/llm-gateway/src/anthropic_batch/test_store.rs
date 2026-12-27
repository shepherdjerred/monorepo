use crate::db::PostgresStore;
use crate::types::GatewayError;
use uuid::Uuid;

pub(crate) async fn postgres_batch_test_store() -> Result<PostgresStore, Box<dyn std::error::Error>>
{
    let url = std::env::var("LLM_GATEWAY_BATCH_TEST_DATABASE_URL")?;
    let parsed = reqwest::Url::parse(&url)?;
    if parsed.host_str() != Some("127.0.0.1") || !parsed.path().starts_with("/llm_gateway_test_") {
        return Err(
            std::io::Error::other("expected the disposable batch database on loopback").into(),
        );
    }
    Ok(PostgresStore::connect_and_migrate(&url).await?)
}

/// A migrated schema of its own, for tests of state that applies to every key or row.
pub(crate) struct IsolatedSchema {
    name: String,
    url: String,
    admin: PostgresStore,
}

impl IsolatedSchema {
    pub(crate) async fn create() -> Result<Self, Box<dyn std::error::Error>> {
        let admin = postgres_batch_test_store().await?;
        let name = format!("limits_{}", Uuid::new_v4().simple());
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {name}")))
            .execute(admin.pool())
            .await?;
        let mut url = reqwest::Url::parse(&std::env::var("LLM_GATEWAY_BATCH_TEST_DATABASE_URL")?)?;
        url.query_pairs_mut()
            .append_pair("options[search_path]", &name);
        Ok(Self {
            name,
            url: url.into(),
            admin,
        })
    }

    pub(crate) async fn replica(&self) -> Result<PostgresStore, GatewayError> {
        PostgresStore::connect_and_migrate(&self.url).await
    }

    /// Connections to the schema without this release's migrations.
    pub(crate) async fn pool(&self) -> Result<sqlx::PgPool, sqlx::Error> {
        sqlx::PgPool::connect(&self.url).await
    }

    pub(crate) async fn drop(self) -> Result<(), sqlx::Error> {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "DROP SCHEMA {} CASCADE",
            self.name
        )))
        .execute(self.admin.pool())
        .await?;
        Ok(())
    }
}
