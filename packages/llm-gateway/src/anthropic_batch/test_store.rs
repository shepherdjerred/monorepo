use crate::db::PostgresStore;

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
