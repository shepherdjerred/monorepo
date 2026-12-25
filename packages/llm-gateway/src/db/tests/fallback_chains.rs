//! Migration 0010 with the statements of the release before it.

use super::*;
use crate::anthropic_batch::test_store::postgres_batch_test_store;
use crate::types::{FallbackTarget, KeepSaved, default_retry_statuses};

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

/// Holds one update open, so that a second one starts from what the first has not yet saved.
#[tokio::test]
async fn postgres_an_update_keeps_a_chain_that_another_is_saving()
-> Result<(), Box<dyn std::error::Error>> {
    let store = postgres_batch_test_store().await?;
    let target = |model: &str| FallbackTarget {
        provider: Provider::Groq.into(),
        model: model.to_owned(),
    };
    let mut alias = ModelAlias {
        alias: Uuid::new_v4().to_string(),
        target_provider: Provider::Openai.into(),
        target_model: "a".to_owned(),
        fallback_provider: None,
        fallback_model: None,
        fallback_chain: vec![target("old")],
        retry_on_statuses: vec![503],
        enabled: true,
        updated_at: Utc::now(),
    };
    store.upsert_alias(alias.clone()).await?;

    let mut first = store.pool().begin().await?;
    alias.fallback_chain = vec![target("new")];
    let keep = KeepSaved::default();
    super::super::aliases::save(&mut first, alias.clone(), keep).await?;
    let second = ModelAlias {
        target_model: "b".to_owned(),
        fallback_chain: Vec::new(),
        ..alias.clone()
    };
    let keep = KeepSaved {
        fallback_chain: true,
        retry_on_statuses: true,
    };
    let (saved, committed) = tokio::join!(store.update_alias(second, keep), async {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        first.commit().await
    });
    committed?;
    let saved = saved?;
    assert_eq!(saved.target_model, "b");
    assert_eq!(saved.fallback_chain, [target("new")]);
    store.delete_alias(&saved.alias).await?;
    Ok(())
}
