use super::*;
use crate::attribution::{NewSpendEvent, build_spend_event};
use crate::db::MemoryStore;
use crate::types::limits::LimitStore;
use crate::types::{
    BillingMode, BudgetPeriod, CallerContext, CreateVirtualKeyInput, ModelAlias, NormalizedUsage,
};
use chrono::Duration as ChronoDuration;
use std::path::Path;

fn load_catalog() -> Result<Arc<ModelCatalog>, GatewayError> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
    ModelCatalog::from_file(&path).map(Arc::new)
}

async fn seed_moderation_key(
    store: &MemoryStore,
    rpm: Option<i32>,
    tpm: Option<i32>,
    allowed_models: Vec<String>,
) -> Result<VirtualKeyRecord, GatewayError> {
    store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: "storm-brain".to_owned(),
                workload: "storm-brain".to_owned(),
                owner: "jerred".to_owned(),
                allowed_providers: vec!["openai".to_owned(), "anthropic".to_owned()],
                allowed_models,
                rpm_limit: rpm,
                tpm_limit: tpm,
                expires_at: None,
                ..Default::default()
            },
            "gw_33334444".to_owned(),
            "hash_mod".to_owned(),
        )
        .await
}

async fn record_api_cost(
    store: &MemoryStore,
    key: &VirtualKeyRecord,
    cost_usd: f64,
) -> Result<(), GatewayError> {
    let caller = CallerContext {
        virtual_key_id: Some(key.id),
        caller: key.name.clone(),
        host: "cluster".to_owned(),
        ..Default::default()
    };
    let event = build_spend_event(NewSpendEvent {
        caller: &caller,
        trace_id: None,
        billing_mode: BillingMode::Api,
        provider: Provider::Openai,
        model: "gpt-6-luna".to_owned(),
        usage: NormalizedUsage::default(),
        cost_usd,
        cost_basis: Some(crate::types::CostBasis::Catalog),
        status_code: 200,
        duration_ms: 15,
        created_at: Utc::now(),
    });
    store.record_spend(event).await
}

#[tokio::test]
async fn zero_cost_moderation_bypasses_exhausted_paid_budgets() -> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let catalog = load_catalog()?;
    let key = seed_moderation_key(&store, None, None, Vec::new()).await?;

    // Exhaust virtual key daily budget, shared OpenAI provider budget, and shared global budget.
    store
        .upsert_budget(key.id, BudgetPeriod::Daily, Some(0.5), 1.0)
        .await?;
    store
        .upsert_shared_budget(Some(Provider::Openai), BudgetPeriod::Daily, Some(1.0), 2.0)
        .await?;
    store
        .upsert_shared_budget(None, BudgetPeriod::Daily, Some(1.0), 2.0)
        .await?;
    record_api_cost(&store, &key, 5.0).await?;
    store
        .upsert_alias(ModelAlias {
            alias: "mod-guard".to_owned(),
            target_provider: Provider::Openai.into(),
            target_model: "omni-moderation-latest".to_owned(),
            fallback_provider: None,
            fallback_model: None,
            fallback_chain: Vec::new(),
            retry_on_statuses: Vec::new(),
            enabled: true,
            updated_at: Utc::now(),
        })
        .await?;

    let engine = PolicyEngine::new(store).with_catalog(catalog);

    // Free moderation models (direct, pricing alias, gateway alias, and default moderation path)
    // are admitted even though every paid budget is exhausted, with no false soft-limit warnings.
    for model in [
        "omni-moderation-latest",
        "omni-moderation-2024-09-26",
        "mod-guard",
    ] {
        let decision = engine
            .evaluate_request(&key, Provider::Openai, Some(model), 10)
            .await?;
        assert!(decision.soft_limits_exceeded.is_empty(), "{model}");
    }
    let default_mod = engine
        .evaluate_request_with_cost_hint(&key, Provider::Openai, None, 10, true)
        .await?;
    assert!(default_mod.soft_limits_exceeded.is_empty());

    // Paid models and non-matching providers remain hard-blocked.
    for (provider, model, is_zero_cost_endpoint) in [
        (Provider::Openai, Some("gpt-6-luna"), false),
        (Provider::Openai, Some("gpt-4o-mini"), true),
        (Provider::Openai, None, false),
        (Provider::Anthropic, Some("omni-moderation-latest"), false),
    ] {
        let err = engine
            .evaluate_request_with_cost_hint(&key, provider, model, 10, is_zero_cost_endpoint)
            .await;
        assert!(
            matches!(err, Err(ref r) if matches!(r.error, GatewayError::BudgetExceeded(_))),
            "expected budget block for {provider:?} {model:?}"
        );
    }
    Ok(())
}

#[tokio::test]
async fn zero_cost_moderation_still_enforces_kill_switches_acls_and_rate_limits()
-> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let catalog = load_catalog()?;
    let key = seed_moderation_key(
        &store,
        Some(1),
        Some(100),
        vec!["omni-moderation-latest".to_owned()],
    )
    .await?;
    // Exhaust shared budget so we verify non-budget guards still fire alongside budget exemption.
    store
        .upsert_shared_budget(Some(Provider::Openai), BudgetPeriod::Daily, Some(0.0), 0.0)
        .await?;
    let engine = PolicyEngine::new(store.clone()).with_catalog(catalog);

    // Disabled and expired keys are still refused.
    let disabled = VirtualKeyRecord {
        enabled: false,
        ..key.clone()
    };
    let err = engine
        .evaluate_request(
            &disabled,
            Provider::Openai,
            Some("omni-moderation-latest"),
            1,
        )
        .await;
    assert!(matches!(err, Err(ref r) if r.reason == Some(RejectionReason::KeyDisabled)));

    let expired = VirtualKeyRecord {
        expires_at: Some(Utc::now() - ChronoDuration::seconds(1)),
        ..key.clone()
    };
    let err = engine
        .evaluate_request(
            &expired,
            Provider::Openai,
            Some("omni-moderation-latest"),
            1,
        )
        .await;
    assert!(matches!(err, Err(ref r) if r.reason == Some(RejectionReason::KeyExpired)));

    // Model ACL denial still blocks unpermitted moderation aliases.
    let acl_err = engine
        .evaluate_request(
            &key,
            Provider::Openai,
            Some("omni-moderation-2024-09-26"),
            1,
        )
        .await;
    assert!(matches!(acl_err, Err(ref r) if r.reason == Some(RejectionReason::ModelDenied)));

    // Kill switches (model, provider, virtual key, global) still block moderation.
    for (scope, target) in [
        (KillSwitchScope::Model, "omni-moderation-latest"),
        (KillSwitchScope::Provider, "openai"),
        (KillSwitchScope::VirtualKey, "storm-brain"),
        (KillSwitchScope::Global, "all"),
    ] {
        store
            .upsert_kill_switch(scope, target.to_owned(), "safety".to_owned(), true)
            .await?;
        let blocked = engine
            .evaluate_request(&key, Provider::Openai, Some("omni-moderation-latest"), 1)
            .await;
        assert!(
            matches!(blocked, Err(ref r) if r.reason == Some(RejectionReason::KillSwitch)),
            "expected kill switch for {scope:?}:{target}"
        );
        store
            .upsert_kill_switch(scope, target.to_owned(), "cleared".to_owned(), false)
            .await?;
    }

    // TPM and RPM rate limits still apply to zero-cost moderation requests.
    let tpm_err = engine
        .evaluate_request(&key, Provider::Openai, Some("omni-moderation-latest"), 200)
        .await;
    assert!(matches!(tpm_err, Err(ref r) if r.reason == Some(RejectionReason::TpmLimit)));

    engine
        .evaluate_request(&key, Provider::Openai, Some("omni-moderation-latest"), 10)
        .await?;
    let rpm_err = engine
        .evaluate_request(&key, Provider::Openai, Some("omni-moderation-latest"), 10)
        .await;
    assert!(matches!(rpm_err, Err(ref r) if r.reason == Some(RejectionReason::RpmLimit)));
    Ok(())
}
