//! Which turns a report covers. Reports over the ledger and the trace index share these filters.

use super::{BillingMode, CostBasis, GatewayError, RecordedProvider};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, QueryBuilder};
use std::str::FromStr;

/// Every filter that is set must match. Within a list, any value may match, and an empty list
/// matches everything.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TurnFilter {
    pub provider: Vec<RecordedProvider>,
    pub billing_mode: Vec<BillingMode>,
    pub host: Vec<String>,
    pub caller: Vec<String>,
    pub model: Vec<String>,
    pub cost_basis: Vec<CostBasis>,
    /// The first digit of the status.
    pub status_class: Vec<i32>,
    pub status_min: Option<i32>,
    pub status_max: Option<i32>,
    pub unpriced_only: bool,
}

/// The columns that turns have in common, whichever table they come from.
pub(crate) struct Turn<'a> {
    pub(crate) provider: RecordedProvider,
    pub(crate) billing_mode: BillingMode,
    pub(crate) host: &'a str,
    pub(crate) caller: &'a str,
    pub(crate) model: &'a str,
    pub(crate) cost_basis: Option<CostBasis>,
    pub(crate) status_code: i32,
    pub(crate) is_unpriced: bool,
}

impl TurnFilter {
    /// Read the filters from a query string's pairs, ignoring other parameters. Lists repeat
    /// their name, because a value may contain a comma.
    pub(crate) fn from_pairs(pairs: &[(String, String)]) -> Result<Self, GatewayError> {
        let mut filter = Self::default();
        for (name, raw) in pairs {
            let value = raw.trim();
            match name.as_str() {
                _ if value.is_empty() => {}
                "status_min" => filter.status_min = Some(parse(name, value)?),
                "status_max" => filter.status_max = Some(parse(name, value)?),
                "unpriced_only" => filter.unpriced_only = parse(name, value)?,
                "provider" => filter.provider.push(RecordedProvider::parse(value)?),
                "billing_mode" => filter.billing_mode.push(parse_billing_mode(value)?),
                "host" => filter.host.push(value.to_owned()),
                "caller" => filter.caller.push(value.to_owned()),
                "model" => filter.model.push(value.to_owned()),
                "cost_basis" => {
                    let basis = CostBasis::parse_stored(value);
                    filter
                        .cost_basis
                        .push(basis.map_err(|_| invalid(name, value))?);
                }
                "status_class" => filter.status_class.push(parse_status_class(value)?),
                _ => {}
            }
        }
        Ok(filter)
    }

    /// Add the filters to a `WHERE` clause. `unpriced` is the table's condition for such a turn.
    pub(crate) fn push(&self, builder: &mut QueryBuilder<'_, Postgres>, unpriced: &str) {
        let providers = self.provider.iter().flat_map(|p| p.storage_labels());
        let modes = self.billing_mode.iter().map(|mode| mode.as_str());
        let bases = self.cost_basis.iter().map(|basis| basis.as_str());
        for (column, values) in [
            ("provider", providers.map(str::to_owned).collect()),
            ("billing_mode", modes.map(str::to_owned).collect()),
            ("host", self.host.clone()),
            ("caller", self.caller.clone()),
            ("model", self.model.clone()),
            ("cost_basis", bases.map(str::to_owned).collect::<Vec<_>>()),
        ] {
            if !values.is_empty() {
                builder.push(format!(" AND {column} = ANY("));
                builder.push_bind(values).push(")");
            }
        }
        if !self.status_class.is_empty() {
            builder.push(" AND status_code / 100 = ANY(");
            builder.push_bind(self.status_class.clone()).push(")");
        }
        if let Some(status) = self.status_min {
            builder.push(" AND status_code >= ").push_bind(status);
        }
        if let Some(status) = self.status_max {
            builder.push(" AND status_code <= ").push_bind(status);
        }
        if self.unpriced_only {
            builder.push(" AND ").push(unpriced);
        }
    }

    pub(crate) fn matches(&self, turn: &Turn<'_>) -> bool {
        let text = |list: &[String], value| list.is_empty() || list.iter().any(|v| v == value);
        any_or_all(&self.provider, &turn.provider)
            && any_or_all(&self.billing_mode, &turn.billing_mode)
            && text(&self.host, turn.host)
            && text(&self.caller, turn.caller)
            && text(&self.model, turn.model)
            && (self.cost_basis.is_empty()
                || turn
                    .cost_basis
                    .is_some_and(|b| self.cost_basis.contains(&b)))
            && any_or_all(&self.status_class, &(turn.status_code / 100))
            && self.status_min.is_none_or(|min| turn.status_code >= min)
            && self.status_max.is_none_or(|max| turn.status_code <= max)
            && (!self.unpriced_only || turn.is_unpriced)
    }
}

fn any_or_all<T: PartialEq>(list: &[T], value: &T) -> bool {
    list.is_empty() || list.contains(value)
}

fn invalid(name: &str, value: &str) -> GatewayError {
    GatewayError::BadRequest(format!("invalid {name} '{value}'"))
}

fn parse<T: FromStr>(name: &str, value: &str) -> Result<T, GatewayError> {
    value.parse().map_err(|_| invalid(name, value))
}

fn parse_billing_mode(value: &str) -> Result<BillingMode, GatewayError> {
    match value.to_ascii_lowercase().as_str() {
        "api" => Ok(BillingMode::Api),
        "subscription" => Ok(BillingMode::Subscription),
        _ => Err(invalid("billing_mode", value)),
    }
}

/// `4xx`, as facets name it.
fn parse_status_class(value: &str) -> Result<i32, GatewayError> {
    let digit = value.strip_suffix("xx").filter(|digit| digit.len() == 1);
    digit
        .and_then(|digit| digit.parse().ok())
        .ok_or_else(|| invalid("status_class", value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter(pairs: &[(&str, &str)]) -> Result<TurnFilter, GatewayError> {
        let pairs: Vec<_> = pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        TurnFilter::from_pairs(&pairs)
    }

    #[test]
    fn lists_repeat_their_name_and_blank_values_do_not_filter() -> Result<(), GatewayError> {
        let found = filter(&[
            ("host", "a,b"),
            ("host", " c "),
            ("host", ""),
            ("billing_mode", "API"),
            ("status_class", "4xx"),
            ("status_class", "5xx"),
            ("provider", ""),
            ("status_min", ""),
            ("status_max", " "),
            ("unpriced_only", ""),
            ("limit", "5"),
        ])?;
        assert_eq!(found.host, ["a,b", "c"]);
        assert_eq!(found.billing_mode, [BillingMode::Api]);
        assert_eq!(found.status_class, [4, 5]);
        assert!(found.provider.is_empty());
        assert_eq!((found.status_min, found.status_max), (None, None));
        assert!(!found.unpriced_only);
        for refused in [
            ("provider", "nobody"),
            ("billing_mode", "free"),
            ("cost_basis", "guess"),
            ("status_class", "404"),
            ("status_class", "-4xx"),
            ("status_min", "low"),
            ("unpriced_only", "1"),
        ] {
            assert!(
                matches!(filter(&[refused]), Err(GatewayError::BadRequest(_))),
                "{refused:?}"
            );
        }
        Ok(())
    }
}
