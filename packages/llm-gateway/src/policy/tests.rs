use super::*;
use crate::attribution::{NewSpendEvent, build_spend_event};
use crate::db::MemoryStore;
use crate::types::limits::LimitStore;
use crate::types::{
    BillingMode, BudgetPeriod, CallerContext, CreateVirtualKeyInput, ModelAlias, NormalizedUsage,
};
use chrono::Duration as ChronoDuration;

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
                expires_at: None,
                ..Default::default()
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
            fallback_chain: Vec::new(),
            retry_on_statuses: Vec::new(),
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
    soft.sort_by_key(|limit| limit.period.as_str());
    assert_eq!(
        soft,
        [BudgetPeriod::Daily, BudgetPeriod::Monthly].map(|period| SoftLimit {
            scope: BudgetScope::VirtualKey,
            period
        })
    );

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
    for (expires_in, expected) in [(-1, Some(RejectionReason::KeyExpired)), (60, None)] {
        let key = VirtualKeyRecord {
            enabled: true,
            expires_at: Some(Utc::now() + ChronoDuration::seconds(expires_in)),
            ..disabled.clone()
        };
        let reason = engine
            .evaluate_request(&key, Provider::Openai, Some("gpt-5"), 1)
            .await
            .err()
            .and_then(|refused| refused.reason);
        assert_eq!(reason, expected);
    }
    Ok(())
}

async fn spend(
    store: &MemoryStore,
    provider: Provider,
    billing_mode: BillingMode,
    cost_usd: f64,
) -> Result<(), GatewayError> {
    let caller = CallerContext::default();
    store
        .record_spend(build_spend_event(NewSpendEvent {
            caller: &caller,
            trace_id: None,
            billing_mode,
            provider,
            model: "m".to_owned(),
            usage: NormalizedUsage::default(),
            cost_usd,
            cost_basis: None,
            status_code: 200,
            duration_ms: 1,
            created_at: Utc::now(),
        }))
        .await
}

#[tokio::test]
async fn shared_budgets_cap_api_spend_from_every_key() -> Result<(), GatewayError> {
    let store = Arc::new(MemoryStore::new());
    let key = seed_key(&store, None, None).await?;
    let daily = BudgetPeriod::Daily;
    store
        .upsert_shared_budget(Some(Provider::Openai), daily, Some(1.0), 5.0)
        .await?;
    store.upsert_shared_budget(None, daily, None, 20.0).await?;
    let engine = PolicyEngine::new(store.clone());
    let ask = async |provider, model| {
        engine
            .evaluate_request(&key, provider, Some(model), 1)
            .await
            .map(|decision| decision.soft_limits_exceeded)
            .map_err(|refused| refused.reason)
    };

    // Subscription turns carry an estimate, not money.
    spend(&store, Provider::Openai, BillingMode::Subscription, 1_000.0).await?;
    assert_eq!(ask(Provider::Openai, "gpt-5").await, Ok(Vec::new()));
    spend(&store, Provider::Openai, BillingMode::Api, 2.0).await?;
    let warned = SoftLimit {
        scope: BudgetScope::Provider,
        period: daily,
    };
    assert_eq!(ask(Provider::Openai, "gpt-5").await, Ok(vec![warned]));
    spend(&store, Provider::Openai, BillingMode::Api, 3.0).await?;
    assert_eq!(
        ask(Provider::Openai, "gpt-5").await,
        Err(Some(RejectionReason::BudgetProvider))
    );
    assert_eq!(ask(Provider::Groq, "llama-3").await, Ok(Vec::new()));
    spend(&store, Provider::Anthropic, BillingMode::Api, 15.0).await?;
    assert_eq!(
        ask(Provider::Groq, "llama-3").await,
        Err(Some(RejectionReason::BudgetGlobal))
    );
    let warning_only = crate::types::limits::SharedBudgetEnforcement {
        warning_only: true,
        ..Default::default()
    };
    store
        .upsert_shared_budget_with_enforcement(None, daily, Some(10.0), 20.0, warning_only.clone())
        .await?;
    store
        .upsert_shared_budget_with_enforcement(
            Some(Provider::Openai),
            daily,
            Some(1.0),
            5.0,
            warning_only,
        )
        .await?;
    store
        .upsert_shared_budget_with_enforcement(
            Some(Provider::Openai),
            BudgetPeriod::Monthly,
            Some(1.0),
            4.0,
            crate::types::limits::SharedBudgetEnforcement {
                billing_cycle_day: Some(1),
                billing_account_id: Some("project".to_owned()),
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(
        ask(Provider::Openai, "gpt-5")
            .await
            .map(|warnings| warnings.len()),
        Ok(3)
    );
    Ok(())
}

#[test]
fn provider_budget_clamps_short_months_without_shifting_the_next_cycle()
-> Result<(), chrono::ParseError> {
    let utc = |date: &str| DateTime::parse_from_rfc3339(date).map(|value| value.to_utc());
    let now = utc("2027-03-29T01:00:00Z")?;
    let start = budget_period_start(BudgetPeriod::Monthly, now, Some(31));
    assert_eq!(start, utc("2027-02-28T00:00:00Z")?);
    assert_eq!(
        monthly_cycle_at(period_start_utc(BudgetPeriod::Monthly, now), 31),
        utc("2027-03-31T00:00:00Z")?
    );
    Ok(())
}
