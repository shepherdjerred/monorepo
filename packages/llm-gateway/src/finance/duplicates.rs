//! Marks turns that repeat another turn, so that reports, totals and the price backfill skip them.
//!
//! The caller knows which turns are the same call; this only refuses a list that no longer fits the
//! ledger. Nothing but `duplicate_of` changes, so removing the marks restores every figure.

use super::{Finance, decode};
use crate::db::map_sqlx_err;
use crate::db_ledger::change_many_totals;
use crate::types::GatewayError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub(crate) const MAX_ROWS: usize = 500;
/// JSON can move the last digit of a stored cost.
const SAME_COST_USD: f64 = 1e-9;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    Mark,
    Unmark,
}

/// A turn that repeats `duplicate_of`, with what the ledger held when the list was made.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Duplicate {
    id: Uuid,
    duplicate_of: Uuid,
    input_tokens: i64,
    output_tokens: i64,
    cost_usd: f64,
}

const fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DuplicatesRequest {
    action: Action,
    /// Report what would change, and change nothing.
    #[serde(default = "yes")]
    dry_run: bool,
    rows: Vec<Duplicate>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Refusal {
    pub(crate) id: Uuid,
    pub(crate) reason: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct DuplicatesReport {
    pub(crate) dry_run: bool,
    /// Turns that change, or would change in a dry run.
    pub(crate) changed: usize,
    /// Turns that already are as requested.
    pub(crate) unchanged: usize,
    /// Recorded cost of the turns in `changed`.
    pub(crate) changed_usd: f64,
    /// Only a dry run fills it in. A live request with any refusal fails and changes nothing.
    pub(crate) refused: Vec<Refusal>,
}

#[derive(Debug, Deserialize)]
struct Stored {
    id: Uuid,
    has_key: bool,
    created_at: DateTime<Utc>,
    trace_id: Option<String>,
    provider: String,
    input_tokens: i64,
    output_tokens: i64,
    cost_usd: f64,
    duplicate_of: Option<Uuid>,
    has_duplicates: bool,
}

impl DuplicatesRequest {
    fn check(&self) -> Result<(), GatewayError> {
        if self.rows.len() > MAX_ROWS {
            return Err(GatewayError::BadRequest(format!(
                "at most {MAX_ROWS} rows per request"
            )));
        }
        let ids: HashSet<Uuid> = self.rows.iter().map(|row| row.id).collect();
        if ids.len() < self.rows.len() {
            return Err(GatewayError::BadRequest(
                "a turn is in the list twice".to_owned(),
            ));
        }
        Ok(())
    }
}

/// The gateway's first releases did not store the trace of a turn. Such a turn has to be a key's and
/// close in time, because nothing else in the ledger ties it to its duplicate.
fn same_trace(turn: &Stored, kept: &Stored) -> bool {
    match (&turn.trace_id, &kept.trace_id) {
        (Some(turn), Some(kept)) => turn == kept,
        (Some(_), None) => {
            kept.has_key && (turn.created_at - kept.created_at).abs() < Duration::hours(1)
        }
        (None, _) => false,
    }
}

/// `Ok(true)` if the turn has to change, `Ok(false)` if it is as requested already.
fn check_row(
    action: Action,
    row: &Duplicate,
    stored: &HashMap<Uuid, Stored>,
    listed: &HashSet<Uuid>,
) -> Result<bool, &'static str> {
    let turn = stored.get(&row.id).ok_or("no such turn")?;
    if action == Action::Unmark {
        return match turn.duplicate_of {
            None => Ok(false),
            Some(of) if of == row.duplicate_of => Ok(true),
            Some(_) => Err("marked as a duplicate of another turn"),
        };
    }
    let kept = stored
        .get(&row.duplicate_of)
        .ok_or("the turn to keep does not exist")?;
    if turn.has_key {
        return Err("the gateway recorded this turn for a key, so it always counts");
    }
    if row.id == row.duplicate_of {
        return Err("a turn cannot be its own duplicate");
    }
    if kept.duplicate_of.is_some() || listed.contains(&row.duplicate_of) {
        return Err("the turn to keep is a duplicate itself");
    }
    if turn.has_duplicates {
        return Err("other turns are marked as duplicates of this one");
    }
    if turn.provider != kept.provider || !same_trace(turn, kept) {
        return Err("the two turns differ in trace or provider");
    }
    if (turn.input_tokens, turn.output_tokens) != (row.input_tokens, row.output_tokens)
        || (turn.cost_usd - row.cost_usd).abs() > SAME_COST_USD
    {
        return Err("tokens or cost are not what the list says");
    }
    if turn.cost_usd > 0.0 && kept.cost_usd <= 0.0 {
        return Err("only the duplicate has a cost, so it is the one to keep");
    }
    match turn.duplicate_of {
        None => Ok(true),
        Some(of) if of == row.duplicate_of => Ok(false),
        Some(_) => Err("marked as a duplicate of another turn"),
    }
}

impl Finance {
    pub(crate) async fn change_duplicates(
        &self,
        request: &DuplicatesRequest,
    ) -> Result<DuplicatesReport, GatewayError> {
        request.check()?;
        let db_error = |err| map_sqlx_err("duplicate turns", err);
        let ids: Vec<Uuid> = request.rows.iter().map(|row| row.id).collect();
        let kept: Vec<Uuid> = request.rows.iter().map(|row| row.duplicate_of).collect();
        let mut tx = self.store.pool().begin().await.map_err(db_error)?;
        // It also keeps other requests of this kind out until the check below is acted on.
        change_many_totals(&mut tx).await?;
        let stored = sqlx::query_scalar(
            "SELECT to_jsonb(turn) FROM ( \
               SELECT id, virtual_key_id IS NOT NULL AS has_key, created_at, trace_id, provider, \
                      input_tokens, output_tokens, cost_usd, duplicate_of, \
                      EXISTS (SELECT FROM spend_events other \
                              WHERE other.duplicate_of = event.id) AS has_duplicates \
               FROM spend_events event WHERE id = ANY($1) OR id = ANY($2) \
             ) AS turn",
        )
        .bind(&ids)
        .bind(&kept)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        let stored: HashMap<Uuid, Stored> = decode::<Stored>("turn", stored)?
            .into_iter()
            .map(|turn| (turn.id, turn))
            .collect();
        let listed: HashSet<Uuid> = ids.iter().copied().collect();

        let mut report = DuplicatesReport {
            dry_run: request.dry_run,
            changed: 0,
            unchanged: 0,
            changed_usd: 0.0,
            refused: Vec::new(),
        };
        let (mut changed, mut targets) = (Vec::new(), Vec::new());
        for row in &request.rows {
            match check_row(request.action, row, &stored, &listed) {
                Ok(true) => {
                    changed.push(row.id);
                    targets.push((request.action == Action::Mark).then_some(row.duplicate_of));
                    report.changed_usd += stored.get(&row.id).map_or(0.0, |turn| turn.cost_usd);
                }
                Ok(false) => report.unchanged += 1,
                Err(reason) => report.refused.push(Refusal { id: row.id, reason }),
            }
        }
        report.changed = changed.len();
        if request.dry_run {
            return Ok(report);
        }
        if let Some(first) = report.refused.first() {
            return Err(GatewayError::BadRequest(format!(
                "nothing changed: {} of {} rows refused, first {}: {}",
                report.refused.len(),
                request.rows.len(),
                first.id,
                first.reason
            )));
        }
        sqlx::query(
            "UPDATE spend_events SET duplicate_of = new_duplicate_of \
             FROM UNNEST($1::uuid[], $2::uuid[]) AS change (event_id, new_duplicate_of) \
             WHERE id = event_id",
        )
        .bind(&changed)
        .bind(&targets)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        Ok(report)
    }
}
