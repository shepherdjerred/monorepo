use super::PostgresStore;
use crate::anthropic_batch::test_store::postgres_batch_test_store;

const NEWER_VERSION: i64 = 9_999;

/// Reconnects the way a restarted pod does, against the already-migrated database.
async fn restart() -> Result<PostgresStore, Box<dyn std::error::Error>> {
    postgres_batch_test_store().await
}

#[tokio::test]
async fn postgres_starts_after_a_newer_release_migrated_but_rejects_a_changed_migration()
-> Result<(), Box<dyn std::error::Error>> {
    let store = restart().await?;
    sqlx::query(
        "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
         VALUES ($1, 'from a newer release', true, '\\x00', 0)",
    )
    .bind(NEWER_VERSION)
    .execute(store.pool())
    .await?;
    let after_newer = restart().await;
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = $1")
        .bind(NEWER_VERSION)
        .execute(store.pool())
        .await?;
    after_newer?;

    let original: Vec<u8> =
        sqlx::query_scalar("SELECT checksum FROM _sqlx_migrations WHERE version = 1")
            .fetch_one(store.pool())
            .await?;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = '\\x00' WHERE version = 1")
        .execute(store.pool())
        .await?;
    let after_change = restart().await;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = $1 WHERE version = 1")
        .bind(original)
        .execute(store.pool())
        .await?;
    assert!(
        after_change.is_err(),
        "a changed migration must still stop startup"
    );
    Ok(())
}
