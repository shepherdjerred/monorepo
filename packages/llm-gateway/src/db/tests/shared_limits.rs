//! Migrations 0008 and 0009, and the limits that several replicas enforce together.

use super::*;
use crate::anthropic_batch::ledger::{BatchLedger, BatchReservation, BatchReservationItem};
use crate::types::limits::{LimitStore, RateOutcome};
use crate::types::{CallerContext, RejectionReason};
use chrono::Duration;

type TestResult = Result<(), Box<dyn std::error::Error>>;

/// Shared budgets apply to every key, so each test migrates a schema of its own.
pub(super) struct IsolatedSchema {
    name: String,
    url: String,
    admin: PostgresStore,
}

impl IsolatedSchema {
    pub(super) async fn create() -> Result<Self, Box<dyn std::error::Error>> {
        let admin = crate::anthropic_batch::test_store::postgres_batch_test_store().await?;
        let name = format!("limits_{}", Uuid::new_v4().simple());
        sqlx::raw_sql(&format!("CREATE SCHEMA {name}"))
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

    pub(super) async fn replica(&self) -> Result<PostgresStore, GatewayError> {
        PostgresStore::connect_and_migrate(&self.url).await
    }

    /// Connections to the schema without this release's migrations.
    pub(super) async fn pool(&self) -> Result<PgPool, sqlx::Error> {
        PgPool::connect(&self.url).await
    }

    pub(super) async fn drop(self) -> Result<(), sqlx::Error> {
        sqlx::raw_sql(&format!("DROP SCHEMA {} CASCADE", self.name))
            .execute(self.admin.pool())
            .await?;
        Ok(())
    }
}

async fn create_key(
    store: &PostgresStore,
    rpm_limit: Option<i32>,
    tpm_limit: Option<i32>,
    expires_at: Option<DateTime<Utc>>,
) -> Result<VirtualKeyRecord, GatewayError> {
    let input = CreateVirtualKeyInput {
        name: Uuid::new_v4().to_string(),
        workload: "limits-test".to_owned(),
        owner: "test".to_owned(),
        allowed_providers: Vec::new(),
        allowed_models: Vec::new(),
        rpm_limit,
        tpm_limit,
        expires_at,
        ..Default::default()
    };
    store
        .create_virtual_key(input, "gw_test".to_owned(), Uuid::new_v4().to_string())
        .await
}

async fn spend(
    store: &PostgresStore,
    billing_mode: &str,
    provider: &str,
    cost_usd: f64,
) -> Result<(), sqlx::Error> {
    // The column list of the previous release's insert.
    sqlx::query(
        "INSERT INTO spend_events (id, virtual_key_id, caller, host, billing_mode, provider, \
         model, cost_usd, status_code, duration_ms, created_at) \
         VALUES ($1, NULL, 'c', 'h', $2, $3, 'm', $4, 200, 1, NOW())",
    )
    .bind(Uuid::new_v4())
    .bind(billing_mode)
    .bind(provider)
    .bind(cost_usd)
    .execute(store.pool())
    .await?;
    Ok(())
}

#[tokio::test]
async fn postgres_replicas_enforce_one_rate_limit() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let replicas = [schema.replica().await?, schema.replica().await?];
    let requests = create_key(&replicas[0], Some(5), None, None).await?;
    let outcomes = futures_util::future::try_join_all(
        (0..20).map(|n| replicas[n % 2].admit_request(&requests, 1)),
    )
    .await?;
    let (admitted, limited): (Vec<_>, Vec<_>) = outcomes
        .into_iter()
        .partition(|outcome| matches!(outcome, RateOutcome::Admitted(_)));
    assert_eq!(admitted.len(), 5);
    assert!(
        limited
            .iter()
            .all(|outcome| *outcome == RateOutcome::Limited(RejectionReason::RpmLimit))
    );

    let tokens = create_key(&replicas[0], None, Some(100), None).await?;
    let RateOutcome::Admitted(first) = replicas[0].admit_request(&tokens, 90).await? else {
        return Err("the first request must fit".into());
    };
    let over = RateOutcome::Limited(RejectionReason::TpmLimit);
    assert_eq!(replicas[1].admit_request(&tokens, 20).await?, over);
    crate::types::limits::settle_admission(&replicas[1], &first, 10).await;
    assert!(matches!(
        replicas[1].admit_request(&tokens, 20).await?,
        RateOutcome::Admitted(_)
    ));
    replicas[0]
        .adjust_rate_tokens(tokens.id, None, 1_000)
        .await?;
    assert_eq!(replicas[1].admit_request(&tokens, 1).await?, over);

    // Counts older than the window no longer matter.
    sqlx::query(
        "UPDATE rate_limit_buckets SET bucket_start = bucket_start - INTERVAL '62 seconds'",
    )
    .execute(replicas[0].pool())
    .await?;
    assert!(matches!(
        replicas[1].admit_request(&tokens, 1).await?,
        RateOutcome::Admitted(_)
    ));
    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_shared_budgets_cap_api_spend_and_batches_across_keys() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let daily = BudgetPeriod::Daily;
    let anthropic = Some(Provider::Anthropic);
    let first = store.upsert_shared_budget(None, daily, None, 100.0).await?;
    let replaced = store
        .upsert_shared_budget(None, daily, Some(1.0), 100.0)
        .await?;
    assert_eq!(first.id, replaced.id, "one budget for all providers");
    store
        .upsert_shared_budget(anthropic, daily, None, 3.5)
        .await?;
    assert_eq!(store.list_shared_budgets().await?.len(), 2);

    spend(&store, "api", "anthropic", 2.0).await?;
    spend(&store, "api", "openai", 4.0).await?;
    spend(&store, "subscription", "anthropic", 500.0).await?;
    let since = Utc::now() - Duration::hours(1);
    assert_eq!(store.shared_debit_since(anthropic, since).await?, 2.0);
    assert_eq!(store.shared_debit_since(None, since).await?, 6.0);

    let ledger = BatchLedger::new(store.pool().clone());
    let items = [BatchReservationItem {
        custom_id: "a".to_owned(),
        cost_usd: 1.0,
    }];
    let callers = [
        create_key(&store, None, None, None).await?,
        create_key(&store, None, None, None).await?,
        create_key(&store, None, None, Some(Utc::now() - Duration::seconds(1))).await?,
    ]
    .map(|key| CallerContext {
        virtual_key_id: Some(key.id),
        ..Default::default()
    });
    let reserve = |caller| {
        ledger.reserve(BatchReservation {
            caller,
            version: "2023-06-01",
            beta: None,
            items: &items,
        })
    };
    let expired = reserve(&callers[2]).await;
    assert!(matches!(
        expired,
        Err(refused) if matches!(refused.error, GatewayError::Forbidden(_))
            && refused.reason == Some(RejectionReason::KeyExpired)
    ));
    // $1.50 is left, so only one of two simultaneous $1 batches fits.
    let (left, right) = tokio::join!(reserve(&callers[0]), reserve(&callers[1]));
    let refused = match (left, right) {
        (Ok(_), Err(refused)) | (Err(refused), Ok(_)) => refused,
        _ => return Err("exactly one batch must fit".into()),
    };
    assert_eq!(refused.reason, Some(RejectionReason::BudgetProvider));
    assert_eq!(store.shared_debit_since(anthropic, since).await?, 3.0);
    assert_eq!(store.shared_debit_since(None, since).await?, 7.0);
    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_requests_do_not_wait_for_an_open_reservation() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    store
        .upsert_shared_budget(None, BudgetPeriod::Daily, None, 100.0)
        .await?;
    let key = create_key(&store, Some(1_000), None, None).await?;
    let other = create_key(&store, Some(1_000), None, None).await?;

    // Whoever holds the budget keeps the reservation open, as a very large batch would.
    let mut budget = schema.admin.pool().begin().await?;
    sqlx::raw_sql(&format!(
        "SELECT id FROM {}.shared_budgets FOR UPDATE",
        schema.name
    ))
    .execute(&mut *budget)
    .await?;
    let ledger = BatchLedger::new(store.pool().clone());
    let caller = CallerContext {
        virtual_key_id: Some(key.id),
        ..Default::default()
    };
    let items = [BatchReservationItem {
        custom_id: "a".to_owned(),
        cost_usd: 1.0,
    }];
    let reservation = ledger.reserve(BatchReservation {
        caller: &caller,
        version: "2023-06-01",
        beta: None,
        items: &items,
    });
    let requests = async {
        let has_the_key = "SELECT id FROM virtual_keys WHERE id = $1 FOR NO KEY UPDATE SKIP LOCKED";
        while sqlx::query(has_the_key)
            .bind(key.id)
            .fetch_optional(store.pool())
            .await?
            .is_some()
        {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        // More requests than the pool has connections, then one with another key.
        let same_key = (0..40).map(|_| store.admit_request(&key, 1));
        let admitted = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            futures_util::future::try_join_all(same_key).await?;
            store.admit_request(&other, 1).await
        })
        .await;
        budget.rollback().await?;
        assert!(matches!(admitted??, RateOutcome::Admitted(_)));
        Ok::<_, Box<dyn std::error::Error>>(())
    };
    let (reserved, requests) = tokio::join!(reservation, requests);
    requests?;
    assert!(reserved.is_ok(), "the reservation itself must go through");
    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_shared_limits_migration_keeps_the_previous_release_working() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    // The previous release writes and reads keys without the new column.
    sqlx::query(
        "INSERT INTO virtual_keys (id, name, key_prefix, key_hash, workload, owner, \
         allowed_providers, allowed_models, rpm_limit, tpm_limit, enabled, created_at, revoked_at) \
         VALUES ($1, 'old', 'gw_old', 'old-hash', 'w', 'o', '[]', '[]', NULL, NULL, TRUE, NOW(), NULL)",
    )
    .bind(Uuid::new_v4())
    .execute(store.pool())
    .await?;
    let old = store.find_virtual_key_by_hash("old-hash").await?;
    assert!(old.is_some_and(|key| key.expires_at.is_none()));
    spend(&store, "api", "openai", 1.0).await?;
    schema.drop().await?;
    Ok(())
}
