//! Migration 0010 with the statements of the release before it.

use super::*;
use crate::anthropic_batch::test_store::postgres_batch_test_store;
use crate::types::{FallbackTarget, default_retry_statuses};

/// The upsert issued by replicas still running the previous release.
const PREVIOUS_RELEASE_UPSERT: &str = "INSERT INTO model_aliases \
    (alias, target_provider, target_model, fallback_provider, fallback_model, enabled, updated_at) \
    VALUES ($1, 'openai', $2, NULL, NULL, TRUE, NOW()) \
    ON CONFLICT (alias) DO UPDATE SET target_model = EXCLUDED.target_model";

#[tokio::test]
async fn postgres_fallback_chains_survive_writes_from_the_previous_release()
-> Result<(), Box<dyn std::error::Error>> {
    let store = postgres_batch_test_store().await?;
    let name = Uuid::new_v4().to_string();
    let write_as_previous_release = async |model: &str| {
        sqlx::query(PREVIOUS_RELEASE_UPSERT)
            .bind(&name)
            .bind(model)
            .execute(store.pool())
            .await
    };
    let read = async || {
        let aliases = store.list_aliases().await?;
        aliases
            .into_iter()
            .find(|alias| alias.alias == name)
            .ok_or_else(|| GatewayError::NotFound(name.clone()))
    };
    write_as_previous_release("a").await?;
    let mut alias = read().await?;
    assert!(alias.fallback_chain.is_empty());
    assert_eq!(alias.retry_on_statuses, default_retry_statuses());

    let chain = vec![FallbackTarget {
        provider: Provider::Groq.into(),
        model: "openai/gpt-oss-120b".to_owned(),
    }];
    alias.fallback_chain.clone_from(&chain);
    alias.retry_on_statuses = vec![503];
    store.upsert_alias(alias).await?;
    write_as_previous_release("b").await?;
    let alias = read().await?;
    assert_eq!(alias.target_model, "b");
    assert_eq!(alias.fallback_chain, chain);
    assert_eq!(alias.retry_on_statuses, [503]);
    store.delete_alias(&name).await?;
    Ok(())
}
