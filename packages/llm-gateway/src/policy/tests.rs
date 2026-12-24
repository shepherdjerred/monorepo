use super::*;
use crate::attribution::{NewSpendEvent, build_spend_event};
use crate::db::MemoryStore;
use crate::types::{
    BillingMode, CallerContext, CreateVirtualKeyInput, ModelAlias, NormalizedUsage,
};

async fn seed_key(
    store: &MemoryStore,
    rpm: Option<i32>,
    tpm: Option<i32>,
) -> Result<VirtualKeyRecord, GatewayError> {
    store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "test-key".to_owned(),
                workload: "tests".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned(), "groq".to_owned()],
                allowed_models: vec!["gpt-5".to_owned(), "llama-*".to_owned()],
                rpm_limit: rpm,
                tpm_limit: tpm,
            },
            "gw_11112222".to_owned(),
            "hash_test".to_owned(),
        )
        .await
}

#[tokio::test]
async fn resolves_model_alias_and_checks_acl() -> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let key = seed_key(&store, None, None).await?;
    store
        .upsert_alias(ModelAlias {
            alias: "fast".to_owned(),
            target_provider: Provider::Groq.into(),
            target_model: "llama-3.3-70b".to_owned(),
            fallback_provider: None,
            fallback_model: None,
            enabled: true,
            updated_at: Utc::now(),
        })
        .await?;

    let engine = PolicyEngine::new(store);
    let decision = engine
        .evaluate_request(&key, Provider::Openai, Some("fast"), 100)
        .await?;
    assert_eq!(decision.provider, Provider::Groq);
    assert_eq!(decision.model.as_deref(), Some("llama-3.3-70b"));
    assert_eq!(decision.alias_applied.as_deref(), Some("fast"));

    let denied = engine
        .evaluate_request(&key, Provider::Anthropic, Some("claude-sonnet-4"), 100)
        .await;
    assert!(matches!(denied, Err(ref r) if r.reason == Some(RejectionReason::ProviderDenied)));
    Ok(())
}

#[tokio::test]
async fn enforces_kill_switches() -> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let key = seed_key(&store, None, None).await?;
    let engine = PolicyEngine::new(store.clone());

    store
        .upsert_kill_switch(
            KillSwitchScope::Model,
            "gpt-5".to_owned(),
            "incident".to_owned(),
            true,
        )
        .await?;

    let res = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 50)
        .await;
    assert!(matches!(res, Err(ref r) if r.reason == Some(RejectionReason::KillSwitch)));

    store
        .upsert_kill_switch(
            KillSwitchScope::Model,
            "gpt-5".to_owned(),
            "resolved".to_owned(),
            false,
        )
        .await?;
    engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 50)
        .await?;

    store
        .upsert_kill_switch(
            KillSwitchScope::Global,
            "all".to_owned(),
            "emergency".to_owned(),
            true,
        )
        .await?;
    let global_res = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 50)
        .await;
    assert!(matches!(global_res, Err(ref r) if r.reason == Some(RejectionReason::KillSwitch)));
    Ok(())
}

#[tokio::test]
async fn enforces_hard_budget_and_rate_limits() -> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let key = seed_key(&store, Some(2), Some(500)).await?;
    store
        .upsert_budget(key.id, BudgetPeriod::Daily, Some(2.0), 5.0)
        .await?;

    let engine = PolicyEngine::new(store.clone());
    let d1 = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 300)
        .await?;
    assert!(d1.soft_limits_exceeded.is_empty());
    let tpm_err = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 300)
        .await;
    assert!(matches!(tpm_err, Err(ref r) if r.reason == Some(RejectionReason::TpmLimit)));
    engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 100)
        .await?;
    let rpm_err = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 10)
        .await;
    assert!(matches!(rpm_err, Err(ref r) if r.reason == Some(RejectionReason::RpmLimit)));

    store
        .record_spend(build_spend_event(NewSpendEvent {
            caller: &CallerContext {
                virtual_key_id: Some(key.id),
                caller: key.name.clone(),
                host: "local".to_owned(),
                ..Default::default()
            },
            trace_id: None,
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: "gpt-5".to_owned(),
            usage: NormalizedUsage::default(),
            cost_usd: 5.50,
            cost_basis: None,
            status_code: 200,
            duration_ms: 40,
            created_at: Utc::now(),
        }))
        .await?;

    let budget_err = PolicyEngine::new(store)
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 10)
        .await;
    assert!(
        matches!(budget_err, Err(ref r) if r.reason == Some(RejectionReason::BudgetDaily) && matches!(r.error, GatewayError::BudgetExceeded(_)))
    );
    Ok(())
}

#[tokio::test]
async fn soft_limits_and_model_denials_are_reported_by_kind() -> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let key = seed_key(&store, None, None).await?;
    for period in [BudgetPeriod::Daily, BudgetPeriod::Monthly] {
        store.upsert_budget(key.id, period, Some(0.0), 5.0).await?;
    }
    let engine = PolicyEngine::new(store);
    let mut soft = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 1)
        .await?
        .soft_limits_exceeded;
    soft.sort_by_key(|period| period.as_str());
    assert_eq!(soft, [BudgetPeriod::Daily, BudgetPeriod::Monthly]);

    let denied = engine
        .evaluate_request(&key, Provider::Openai, Some("gpt-4"), 1)
        .await;
    assert!(matches!(denied, Err(ref r) if r.reason == Some(RejectionReason::ModelDenied)));
    let disabled = VirtualKeyRecord {
        enabled: false,
        ..key
    };
    let refused = engine
        .evaluate_request(&disabled, Provider::Openai, Some("gpt-5"), 1)
        .await;
    assert!(matches!(refused, Err(ref r) if r.reason == Some(RejectionReason::KeyDisabled)));
    Ok(())
}
