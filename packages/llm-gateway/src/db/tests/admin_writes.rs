//! Migration 0011: key rotation and deletion, and the audit log.

use super::*;
use crate::anthropic_batch::test_store::IsolatedSchema;
use crate::types::admin::{
    ACTOR, AdminStore, AuditEntry, AuditQuery, BudgetOwner, VirtualKeyPatch,
};
use crate::types::limits::LimitStore;
use crate::types::passthrough::PassthroughStore;
use chrono::Duration;

type TestResult = Result<(), Box<dyn std::error::Error>>;

async fn log_of(store: &PostgresStore, id: Uuid) -> Result<Vec<AuditEntry>, GatewayError> {
    let resource_id = Some(id.to_string());
    let query = AuditQuery {
        resource_id,
        ..AuditQuery::default()
    };
    store.audit_log(query).await
}

#[tokio::test]
async fn postgres_policy_changes_are_logged_with_their_actor() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let input = CreateVirtualKeyInput {
        name: "svc".to_owned(),
        rpm_limit: Some(5),
        ..CreateVirtualKeyInput::default()
    };
    let key = store
        .create_virtual_key(input, "gw_a".to_owned(), "hash-a".to_owned())
        .await?;
    let patch: VirtualKeyPatch =
        serde_json::from_value(serde_json::json!({"rpm_limit": null, "tags": ["prod"]}))?;
    let patched = ACTOR
        .scope("jo".to_owned(), store.update_virtual_key(key.id, patch))
        .await?;
    assert_eq!(
        (patched.rpm_limit, patched.tags),
        (None, vec!["prod".to_owned()])
    );

    let grace = Some(Utc::now() + Duration::hours(1));
    store
        .rotate_virtual_key(key.id, "gw_b".to_owned(), "hash-b".to_owned(), grace)
        .await?;
    for hash in ["hash-a", "hash-b"] {
        let found = store.find_virtual_key_by_hash(hash).await?;
        assert_eq!(
            found.map(|k| (k.id, k.accepts_hash(hash))),
            Some((key.id, true))
        );
    }
    // The second rotation without a grace period ends the first one's as well.
    store
        .rotate_virtual_key(key.id, "gw_c".to_owned(), "hash-c".to_owned(), None)
        .await?;
    assert!(store.find_virtual_key_by_hash("hash-a").await?.is_none());
    assert!(store.find_virtual_key_by_hash("hash-b").await?.is_none());
    store.touch_virtual_key(key.id).await?;
    let used = store.find_virtual_key_by_hash("hash-c").await?;
    assert!(used.is_some_and(|key| key.last_used_at.is_some()));

    // A change by a replica on the previous release is logged too, without an actor.
    sqlx::query("UPDATE virtual_keys SET enabled = FALSE, revoked_at = NOW() WHERE id = $1")
        .bind(key.id)
        .execute(store.pool())
        .await?;
    // Writing the same value again is not a change.
    store.set_virtual_key_enabled(key.id, false).await?;
    let budget = store
        .upsert_budget(key.id, BudgetPeriod::Daily, None, 1.0)
        .await?;
    store.delete_virtual_key(key.id).await?;

    let log = log_of(&store, key.id).await?;
    let events: Vec<_> = log
        .iter()
        .rev()
        .map(|entry| (entry.action.as_str(), entry.actor.as_str()))
        .collect();
    assert_eq!(
        events,
        [
            ("create", "gateway"),
            ("update", "jo"),
            ("rotate", "gateway"),
            ("rotate", "gateway"),
            ("update", "unattributed"),
            ("delete", "gateway"),
        ]
    );
    assert_eq!(log[4].diff["before"]["rpm_limit"], 5);
    assert_eq!(log[4].diff["after"]["rpm_limit"], serde_json::Value::Null);
    assert!(!serde_json::to_string(&log)?.contains("hash"));
    let budget_log = log_of(&store, budget.id).await?;
    assert_eq!(budget_log.len(), 2, "the key's budget went with it");

    let page = AuditQuery {
        before: Some(log[0].id),
        resource_type: Some("virtual_key".to_owned()),
        limit: Some(1),
        ..AuditQuery::default()
    };
    let page = store.audit_log(page).await?;
    assert_eq!(page.iter().map(|e| e.id).collect::<Vec<_>>(), [log[1].id]);
    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_deleted_keys_never_authenticate_again() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let store = schema.replica().await?;
    let input = || CreateVirtualKeyInput {
        name: "svc".to_owned(),
        ..CreateVirtualKeyInput::default()
    };
    let key = store
        .create_virtual_key(input(), "gw_a".to_owned(), "hash-a".to_owned())
        .await?;
    sqlx::query(
        "INSERT INTO spend_events (id, virtual_key_id, caller, host, billing_mode, provider, \
         model, cost_usd, status_code, duration_ms, created_at) \
         VALUES ($1, $2, 'c', 'h', 'api', 'openai', 'm', 2.5, 200, 1, NOW())",
    )
    .bind(Uuid::new_v4())
    .bind(key.id)
    .execute(store.pool())
    .await?;
    let now = Utc::now();
    let usage = store.key_usage(now).await?;
    assert!(
        usage
            .get(&key.id)
            .is_some_and(|used| used.spend_24h_usd == 2.5)
    );
    store.delete_virtual_key(key.id).await?;
    assert!(store.delete_virtual_key(key.id).await.is_err());
    assert!(store.set_virtual_key_enabled(key.id, true).await.is_err());
    assert!(store.list_virtual_keys().await?.is_empty());

    // The previous release does not know about deletion and could still enable the row.
    sqlx::query("UPDATE virtual_keys SET enabled = TRUE, revoked_at = NULL WHERE id = $1")
        .bind(key.id)
        .execute(store.pool())
        .await?;
    assert!(store.find_virtual_key_by_hash("hash-a").await?.is_none());
    let day_ago = now - Duration::days(1);
    let owner = BudgetOwner::VirtualKey(key.id);
    let spend = store.budget_spend(owner, day_ago).await?;
    assert_eq!((spend.spent_usd, spend.reserved_usd), (2.5, 0.0));
    let again = store
        .create_virtual_key(input(), "gw_b".to_owned(), "hash-b".to_owned())
        .await?;
    assert_ne!(again.id, key.id);

    let shared = store
        .upsert_shared_budget(None, BudgetPeriod::Daily, None, 9.0)
        .await?;
    store.delete_shared_budget(shared.id).await?;
    assert!(store.delete_shared_budget(shared.id).await.is_err());
    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_admin_writes_migration_does_not_deadlock_with_a_budget_write() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let pool = schema.pool().await?;
    migrations::run_through(&pool, 10).await?;
    let key_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO virtual_keys (id, name, key_prefix, key_hash, workload, owner) \
         VALUES ($1, 'svc', 'gw_a', 'hash-a', 'w', 'o')",
    )
    .bind(key_id)
    .execute(&pool)
    .await?;

    // A budget write of the previous release, stopped between its two locks.
    let mut write = pool.begin().await?;
    sqlx::raw_sql("LOCK TABLE budgets IN ROW EXCLUSIVE MODE")
        .execute(&mut *write)
        .await?;
    let migrating = pool.clone();
    let migration = tokio::spawn(async move { migrations::run_through(&migrating, 11).await });
    let waits_for_the_write = "SELECT EXISTS (SELECT FROM pg_locks \
         WHERE relation = 'budgets'::regclass AND NOT granted)";
    while !sqlx::query_scalar::<_, bool>(waits_for_the_write)
        .fetch_one(&pool)
        .await?
    {
        assert!(!migration.is_finished(), "the migration must wait");
        tokio::task::yield_now().await;
    }
    // The foreign key check locks virtual_keys.
    sqlx::query(
        "INSERT INTO budgets (id, virtual_key_id, period, hard_limit_usd) \
         VALUES ($1, $2, 'daily', 5.0)",
    )
    .bind(Uuid::new_v4())
    .bind(key_id)
    .execute(&mut *write)
    .await?;
    write.commit().await?;
    migration.await??;
    pool.close().await;
    schema.drop().await?;
    Ok(())
}

#[tokio::test]
async fn postgres_passthrough_changes_are_shared_and_logged() -> TestResult {
    let schema = IsolatedSchema::create().await?;
    let (store, other) = (schema.replica().await?, schema.replica().await?);
    let host = "api2.cursor.sh".to_owned();
    // Migrating listed Grok Build's host, so that a new CA alone does not start its interception.
    let seeded = store.list_passthroughs().await?;
    assert_eq!(
        seeded.iter().map(|p| &*p.host).collect::<Vec<_>>(),
        [&*host]
    );
    for reason in ["pinning", "wire format"] {
        store
            .set_passthrough(host.clone(), reason.to_owned())
            .await?;
    }
    let listed = other.list_passthroughs().await?;
    assert_eq!(
        listed.iter().map(|p| &*p.reason).collect::<Vec<_>>(),
        ["wire format"]
    );
    other.delete_passthrough(&host).await?;
    assert!(other.delete_passthrough(&host).await.is_err());
    assert!(store.list_passthroughs().await?.is_empty());
    let restarted = schema.replica().await?;
    assert!(restarted.list_passthroughs().await?.is_empty());

    let query = AuditQuery {
        resource_type: Some("connect_passthrough".to_owned()),
        resource_id: Some(host),
        ..AuditQuery::default()
    };
    let log = store.audit_log(query).await?;
    let actions: Vec<_> = log.iter().map(|entry| &*entry.action).collect();
    assert_eq!(actions, ["delete", "update", "update", "create"]);
    schema.drop().await?;
    Ok(())
}
