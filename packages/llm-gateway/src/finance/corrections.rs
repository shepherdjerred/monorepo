//! What the corrections of recorded turns share.
//!
//! An operator sends a list of turns with what the ledger held when the list was made. A request is
//! a dry run unless it says otherwise, and one row that no longer fits stops the whole request.

use crate::types::GatewayError;
use serde::Serialize;
use std::collections::HashSet;
use uuid::Uuid;

pub(crate) const MAX_ROWS: usize = 500;
/// JSON can move the last digit of a stored cost.
const SAME_COST_USD: f64 = 1e-9;

pub(super) const fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Refusal {
    pub(crate) id: Uuid,
    pub(crate) reason: &'static str,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct CorrectionReport {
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

impl CorrectionReport {
    /// Counts a row, and says whether it has to change.
    pub(super) fn count(&mut self, id: Uuid, usd: f64, row: Result<bool, &'static str>) -> bool {
        match row {
            Ok(true) => {
                self.changed += 1;
                self.changed_usd += usd;
                return true;
            }
            Ok(false) => self.unchanged += 1,
            Err(reason) => self.refused.push(Refusal { id, reason }),
        }
        false
    }

    pub(super) fn accept_all(&self) -> Result<(), GatewayError> {
        let Some(first) = self.refused.first() else {
            return Ok(());
        };
        Err(GatewayError::BadRequest(format!(
            "nothing changed: {} rows refused, first {}: {}",
            self.refused.len(),
            first.id,
            first.reason
        )))
    }
}

pub(super) fn check_ids(ids: &[Uuid]) -> Result<(), GatewayError> {
    if ids.len() > MAX_ROWS {
        return Err(GatewayError::BadRequest(format!(
            "at most {MAX_ROWS} rows per request"
        )));
    }
    if ids.iter().collect::<HashSet<_>>().len() < ids.len() {
        return Err(GatewayError::BadRequest(
            "a turn is in the list twice".to_owned(),
        ));
    }
    Ok(())
}

/// Whether the ledger still holds the input tokens, output tokens and cost of the list.
pub(super) fn same_use(
    stored: (i64, i64, f64),
    listed: (i64, i64, f64),
) -> Result<(), &'static str> {
    if (stored.0, stored.1) == (listed.0, listed.1) && (stored.2 - listed.2).abs() <= SAME_COST_USD
    {
        Ok(())
    } else {
        Err("tokens or cost are not what the list says")
    }
}
