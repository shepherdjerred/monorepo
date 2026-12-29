//! Corrects imported turns that a subscription paid for but that say `api`.
//!
//! As with [`super::duplicates`], the caller knows which turns these are and this refuses a list that
//! no longer fits. The turn keeps what it said in `recorded_billing_mode`, so undoing it is exact.
//! Tokens, cost and cost basis stay: the cost is what the same use costs through the API.

use super::corrections::{CorrectionReport, check_ids, same_use, yes};
use super::{Finance, decode};
use crate::db::map_sqlx_err;
use crate::db_ledger::change_many_totals;
use crate::types::GatewayError;
use serde::Deserialize;
use std::collections::HashMap;
use uuid::Uuid;

const API: &str = "api";
const SUBSCRIPTION: &str = "subscription";

/// The archived traces that are certain to be the turn `event`. Older turns do not name their span.
macro_rules! own_trace {
    () => {
        "trace.trace_id = event.trace_id AND trace.provider = event.provider \
         AND trace.input_tokens = event.input_tokens AND trace.output_tokens = event.output_tokens \
         AND (trace.span_id = event.span_id OR (event.span_id IS NULL AND NOT EXISTS \
               (SELECT FROM trace_archive_index other \
                WHERE other.trace_id = trace.trace_id AND other.span_id <> trace.span_id)))"
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    /// From `api` to `subscription`.
    Correct,
    Undo,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Turn {
    id: Uuid,
    provider: String,
    input_tokens: i64,
    output_tokens: i64,
    cost_usd: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BillingModeRequest {
    action: Action,
    /// Report what would change, and change nothing.
    #[serde(default = "yes")]
    dry_run: bool,
    rows: Vec<Turn>,
}

#[derive(Debug, Deserialize)]
struct Stored {
    id: Uuid,
    has_key: bool,
    is_duplicate: bool,
    provider: String,
    input_tokens: i64,
    output_tokens: i64,
    cost_usd: f64,
    billing_mode: String,
    recorded_billing_mode: Option<String>,
    trace_modes: Vec<String>,
}

/// `Ok(true)` if the turn has to change, `Ok(false)` if it is as requested already.
fn check_row(action: Action, row: &Turn, turn: Option<&Stored>) -> Result<bool, &'static str> {
    let turn = turn.ok_or("no such turn")?;
    if turn.has_key {
        return Err("the gateway recorded this turn for a key, so its billing mode is certain");
    }
    if turn.is_duplicate {
        return Err("this turn is marked as a duplicate");
    }
    if turn.provider != row.provider {
        return Err("the provider is not what the list says");
    }
    same_use(
        (turn.input_tokens, turn.output_tokens, turn.cost_usd),
        (row.input_tokens, row.output_tokens, row.cost_usd),
    )?;
    if turn
        .trace_modes
        .iter()
        .any(|mode| *mode != turn.billing_mode)
    {
        return Err("the archived trace has another billing mode");
    }
    let is_corrected = match (
        turn.billing_mode.as_str(),
        turn.recorded_billing_mode.as_deref(),
    ) {
        (API, None) => false,
        (SUBSCRIPTION, Some(API)) => true,
        _ => return Err("the turn did not say api when it was recorded"),
    };
    Ok(is_corrected != (action == Action::Correct))
}

impl Finance {
    pub(crate) async fn change_billing_mode(
        &self,
        request: &BillingModeRequest,
    ) -> Result<CorrectionReport, GatewayError> {
        let db_error = |err| map_sqlx_err("billing mode", err);
        let ids: Vec<Uuid> = request.rows.iter().map(|row| row.id).collect();
        check_ids(&ids)?;
        let mut tx = self.store.pool().begin().await.map_err(db_error)?;
        // It also keeps other corrections out until the check below is acted on.
        change_many_totals(&mut tx).await?;
        let stored = sqlx::query_scalar(concat!(
            "SELECT to_jsonb(turn) FROM ( \
               SELECT id, virtual_key_id IS NOT NULL AS has_key, \
                      duplicate_of IS NOT NULL AS is_duplicate, provider, input_tokens, \
                      output_tokens, cost_usd, billing_mode, recorded_billing_mode, \
                      ARRAY(SELECT trace.billing_mode FROM trace_archive_index trace WHERE ",
            own_trace!(),
            ") AS trace_modes FROM spend_events event WHERE id = ANY($1)) AS turn"
        ))
        .bind(&ids)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        let stored: HashMap<Uuid, Stored> = decode::<Stored>("turn", stored)?
            .into_iter()
            .map(|turn| (turn.id, turn))
            .collect();

        let mut report = CorrectionReport {
            dry_run: request.dry_run,
            ..CorrectionReport::default()
        };
        let mut changed = Vec::new();
        for row in &request.rows {
            let turn = stored.get(&row.id);
            let usd = turn.map_or(0.0, |turn| turn.cost_usd);
            if report.count(row.id, usd, check_row(request.action, row, turn)) {
                changed.push(row.id);
            }
        }
        if request.dry_run {
            return Ok(report);
        }
        report.accept_all()?;
        let (mode, recorded) = match request.action {
            Action::Correct => (SUBSCRIPTION, Some(API)),
            Action::Undo => (API, None),
        };
        sqlx::query(
            "UPDATE spend_events SET billing_mode = $2, recorded_billing_mode = $3 \
             WHERE id = ANY($1)",
        )
        .bind(&changed)
        .bind(mode)
        .bind(recorded)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        sqlx::query(concat!(
            "UPDATE trace_archive_index trace SET billing_mode = $2 FROM spend_events event \
             WHERE event.id = ANY($1) AND ",
            own_trace!()
        ))
        .bind(&changed)
        .bind(mode)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(report)
    }
}
