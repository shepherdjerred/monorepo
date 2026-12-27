use super::{BillingMode, CostBasis, GatewayError, RecordedProvider, TraceArchiveRow};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TraceQuery {
    pub limit: Option<i64>,
    pub provider: Option<RecordedProvider>,
    pub billing_mode: Option<BillingMode>,
    pub caller: Option<String>,
    pub model: Option<String>,
    pub session_id: Option<String>,
    pub launch_id: Option<String>,
    pub agent_key: Option<String>,
    pub host: Option<String>,
    pub cost_basis: Option<CostBasis>,
    pub unpriced_only: bool,
    pub status_min: Option<i32>,
    pub status_max: Option<i32>,
    pub since: Option<DateTime<Utc>>,
    /// Exclusive.
    pub until: Option<DateTime<Utc>>,
    pub after: Option<TraceCursor>,
}

/// The last row of a page. Results run from the newest turn to the oldest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TraceCursor {
    pub started_at: DateTime<Utc>,
    pub trace_id: String,
    pub span_id: String,
}

impl TraceCursor {
    pub(crate) fn of(row: &TraceArchiveRow) -> Self {
        Self {
            started_at: row.started_at,
            trace_id: row.trace_id.clone(),
            span_id: row.span_id.clone(),
        }
    }

    pub(crate) fn encode(&self) -> String {
        let micros = self.started_at.timestamp_micros();
        format!("{micros}:{}:{}", self.trace_id, self.span_id)
    }

    pub(crate) fn parse(raw: &str) -> Result<Self, GatewayError> {
        let parse = || {
            let (micros, ids) = raw.split_once(':')?;
            let (trace_id, span_id) = ids.rsplit_once(':')?;
            Some(Self {
                started_at: DateTime::from_timestamp_micros(micros.parse().ok()?)?,
                trace_id: trace_id.to_owned(),
                span_id: span_id.to_owned(),
            })
        };
        parse().ok_or_else(|| GatewayError::BadRequest(format!("invalid cursor '{raw}'")))
    }
}
