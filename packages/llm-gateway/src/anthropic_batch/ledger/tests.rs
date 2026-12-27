use super::*;
use crate::anthropic_batch::results::BatchItemUsage;
use crate::anthropic_batch::test_store::postgres_batch_test_store;
use crate::types::{
    BudgetPeriod, CreateVirtualKeyInput, GatewayStore, NormalizedUsage, RejectionReason,
};
use std::path::Path;

#[tokio::test]
async fn postgres_batch_ledger_replays_results_and_preserves_the_submitting_owner()
-> Result<(), Box<dyn std::error::Error>> {
    let store = postgres_batch_test_store().await?;
    let owner = store
        .create_virtual_key(
            CreateVirtualKeyInput {
                name: Uuid::new_v4().to_string(),
                workload: "batch-ledger-test".to_owned(),
                owner: "test".to_owned(),
                allowed_providers: vec!["anthropic".to_owned()],
                allowed_models: vec![],
                rpm_limit: None,
                tpm_limit: None,
                expires_at: None,
                ..Default::default()
            },
            "gw_test".to_owned(),
            Uuid::new_v4().to_string(),
        )
        .await?;
    store
        .upsert_budget(owner.id, BudgetPeriod::Daily, None, 0.6)
        .await?;
    let caller = CallerContext {
        virtual_key_id: Some(owner.id),
        caller: "original-caller".to_owned(),
        host: "original-host".to_owned(),
        ..Default::default()
    };
    let ledger = BatchLedger::new(store.pool().clone());
    let items = [
        BatchReservationItem {
            custom_id: "charged".to_owned(),
            cost_usd: 0.25,
        },
        BatchReservationItem {
            custom_id: "unbilled".to_owned(),
            cost_usd: 0.25,
        },
    ];
    let reserve = || BatchReservation {
        caller: &caller,
        version: "2023-06-01",
        beta: None,
        items: &items,
    };
    let (left, right) = tokio::join!(ledger.reserve(reserve()), ledger.reserve(reserve()));
    let batch_id = match (left, right) {
        (Ok(id), Err(refused)) | (Err(refused), Ok(id))
            if refused.reason == Some(RejectionReason::BudgetDaily) =>
        {
            id
        }
        other => {
            return Err(std::io::Error::other(format!(
                "expected one reservation and one budget rejection: {other:?}"
            ))
            .into());
        }
    };
    let provider_id = format!("msgbatch_{}", Uuid::new_v4().simple());
    ledger.accept(batch_id, &provider_id).await?;
    assert!(matches!(
        ledger.find_owned(Uuid::new_v4(), &provider_id).await,
        Err(GatewayError::NotFound(_))
    ));
    let batch = ledger.find_owned(owner.id, &provider_id).await?;
    let initial = ledger
        .claim_due()
        .await?
        .ok_or_else(|| std::io::Error::other("expected the new batch to be due"))?;
    assert_eq!(initial.batch.id, batch_id);
    assert!(ledger.claim_due().await?.is_none());
    ledger.renew_reconciliation(&initial).await?;
    sqlx::query(
        "UPDATE anthropic_batches SET reconcile_lease_until = NOW() - INTERVAL '1 second'
         WHERE id = $1",
    )
    .bind(batch_id)
    .execute(store.pool())
    .await?;
    let claimed = ledger
        .claim_due()
        .await?
        .ok_or_else(|| std::io::Error::other("expected the expired lease to become due"))?;
    assert_eq!(claimed.batch.id, batch_id);
    assert!(ledger.renew_reconciliation(&initial).await.is_err());
    ledger.finish_reconciliation(&initial, false).await?;
    ledger.renew_reconciliation(&claimed).await?;
    let at = Utc::now();
    let since = at - chrono::Duration::minutes(1);
    assert!(store.spend_since(owner.id, since).await?.abs() < f64::EPSILON);
    assert!((store.budget_debit_since(owner.id, since).await? - 0.5).abs() < f64::EPSILON);
    let catalog = ModelCatalog::from_file(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json"),
    )?;
    let item = || BatchItemResult {
        custom_id: "charged".to_owned(),
        outcome: BatchItemOutcome::Succeeded(BatchItemUsage {
            model: "claude-haiku-4-5-20251001".to_owned(),
            usage: NormalizedUsage {
                input_tokens: 400,
                output_tokens: 200,
                web_search_requests: 2,
                ..Default::default()
            },
        }),
    };

    // A caller download and a reconciler can both encounter the same item.
    let (left, right) = tokio::join!(
        ledger.settle_result(&batch, item(), &catalog, at),
        ledger.settle_result(&batch, item(), &catalog, at),
    );
    left?;
    right?;
    let spend_before_cancellation = store.spend_since(owner.id, since).await?;
    assert!(spend_before_cancellation > 0.02 && spend_before_cancellation < 0.03);
    assert!(
        (store.budget_debit_since(owner.id, since).await? - spend_before_cancellation - 0.25).abs()
            < 1e-12
    );
    assert!(ledger.complete(batch_id, at).await.is_err());
    ledger
        .settle_result(
            &batch,
            BatchItemResult {
                custom_id: "unbilled".to_owned(),
                outcome: BatchItemOutcome::Canceled,
            },
            &catalog,
            at,
        )
        .await?;
    ledger.complete(batch_id, at).await?;
    ledger.finish_reconciliation(&claimed, false).await?;
    ledger.settle_result(&batch, item(), &catalog, at).await?;
    let charges = sqlx::query_as::<_, (String, String, String, String)>(
        "SELECT caller, host, model, service_tier FROM spend_events WHERE virtual_key_id = $1",
    )
    .bind(owner.id)
    .fetch_all(store.pool())
    .await?;
    assert_eq!(
        charges,
        [(
            "original-caller".to_owned(),
            "original-host".to_owned(),
            "claude-haiku-4-5-20251001".to_owned(),
            "batch".to_owned()
        )]
    );
    assert!(
        (store.budget_debit_since(owner.id, since).await? - spend_before_cancellation).abs()
            < 1e-12
    );
    assert!(
        ledger
            .find_owned(owner.id, &provider_id)
            .await?
            .settled_at
            .is_some()
    );

    let unknown = ledger
        .reserve(reserve())
        .await
        .map_err(|refused| refused.error)?;
    sqlx::query(
        "UPDATE anthropic_batches SET reserved_at = NOW() - INTERVAL '10 minutes' WHERE id = $1",
    )
    .bind(unknown)
    .execute(store.pool())
    .await?;
    assert!(!ledger.list_unresolved().await?.is_empty());
    assert!(
        ledger
            .recover_release(unknown, Uuid::new_v4(), "fixture verification")
            .await
            .is_err()
    );
    assert!(
        (store.budget_debit_since(owner.id, since).await? - spend_before_cancellation - 0.5).abs()
            < 1e-12
    );
    ledger
        .recover_release(unknown, owner.id, "fixture confirms no upstream submit")
        .await?;
    assert!(
        (store.budget_debit_since(owner.id, since).await? - spend_before_cancellation).abs()
            < 1e-12
    );

    store
        .upsert_budget(owner.id, BudgetPeriod::Daily, None, 1.6)
        .await?;
    let mut due = Vec::new();
    for _ in 0..3 {
        let id = ledger
            .reserve(reserve())
            .await
            .map_err(|refused| refused.error)?;
        let provider_id = format!("msgbatch_{}", Uuid::new_v4().simple());
        ledger.accept(id, &provider_id).await?;
        due.push(id);
    }
    let replicas = BatchLedger::new(store.pool().clone());
    let (first, second, third) =
        tokio::join!(ledger.claim_due(), replicas.claim_due(), ledger.claim_due());
    let active = [first?, second?, third?]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    assert_eq!(active.len(), 2);
    assert_ne!(active[0].batch.id, active[1].batch.id);
    assert!(
        active
            .iter()
            .all(|lease| due[..2].contains(&lease.batch.id))
    );
    for lease in active {
        ledger.finish_reconciliation(&lease, false).await?;
    }
    sqlx::query("DELETE FROM anthropic_batches WHERE id = ANY($1)")
        .bind(&due)
        .execute(store.pool())
        .await?;
    Ok(())
}
