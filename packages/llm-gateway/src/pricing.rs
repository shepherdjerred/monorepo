//! How an observed turn acquired, or did not acquire, a monetary value.

use crate::catalog::{ModelCatalog, PricedCost};
use crate::parsers::price_subscription_usage;
use crate::types::{
    CapturedTurn, GatewayError, NormalizedUsage, Provider, SpendEventDetails, SpendEventRecord,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CostBasis {
    /// The turn should have a price and none could be established.
    Unknown,
    /// Nothing was generated: the request failed, or the endpoint does not run a model.
    NotApplicable,
    Catalog,
    ProviderReported,
    ApiEquivalent,
    Recorded,
}

impl CostBasis {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::NotApplicable => "not_applicable",
            Self::Catalog => "catalog",
            Self::ProviderReported => "provider_reported",
            Self::ApiEquivalent => "api_equivalent",
            Self::Recorded => "recorded",
        }
    }

    pub(crate) fn parse_stored(raw: &str) -> Result<Self, GatewayError> {
        match raw {
            "unknown" => Ok(Self::Unknown),
            "not_applicable" => Ok(Self::NotApplicable),
            "catalog" => Ok(Self::Catalog),
            "provider_reported" => Ok(Self::ProviderReported),
            "api_equivalent" => Ok(Self::ApiEquivalent),
            "recorded" => Ok(Self::Recorded),
            other => Err(GatewayError::Storage(format!(
                "invalid cost basis: {other}"
            ))),
        }
    }
}

impl NormalizedUsage {
    /// The usage a decision is charged for: its input, since decisions have no output price.
    pub(crate) fn without_output(&self) -> Self {
        Self {
            output_tokens: 0,
            audio_output_tokens: 0,
            ..self.clone()
        }
    }

    pub(crate) fn has_priceable_usage(&self) -> bool {
        [
            self.input_tokens,
            self.cached_input_tokens,
            self.cache_read_tokens,
            self.cache_write_tokens,
            self.cache_write_5m_tokens,
            self.cache_write_1h_tokens,
            self.output_tokens,
            self.audio_input_tokens,
            self.cached_audio_input_tokens,
            self.audio_output_tokens,
            self.web_search_requests,
            self.input_chars,
            self.image_count,
        ]
        .into_iter()
        .any(|count| count > 0)
            || self.audio_duration_seconds.is_some()
    }
}

pub(crate) fn price_subscription_turn<'a>(
    catalog: &'a ModelCatalog,
    turn: &CapturedTurn,
) -> Option<PricedCost<'a>> {
    let model = turn
        .response_model
        .as_deref()
        .filter(|model| {
            turn.provider == Provider::Google
                && catalog
                    .pricing_entry(model.strip_prefix("models/").unwrap_or(model))
                    .is_some_and(|entry| {
                        entry.provider == Provider::Google && entry.pricing_aliases.is_some()
                    })
        })
        .unwrap_or(&turn.model);
    price_subscription_usage(catalog, turn.provider, model, &turn.usage, turn.ended_at)
}

impl SpendEventRecord {
    /// What budgets count. PostgreSQL has the same rule in `open_estimate_usd`.
    pub(crate) fn budget_usd(&self) -> f64 {
        let estimate = self.details.estimated_cost_usd;
        self.cost_usd
            + estimate
                .filter(|_| self.cost_basis == Some(CostBasis::Unknown))
                .unwrap_or(0.0)
    }
}

impl CapturedTurn {
    pub(crate) fn price_subscription(&mut self, catalog: Option<&ModelCatalog>) {
        if self.catalog_cost_usd.is_none()
            && let Some(price) = catalog.and_then(|catalog| price_subscription_turn(catalog, self))
        {
            self.apply_price(price);
        }
        self.cost_basis = Some(self.effective_cost_basis());
    }

    pub(crate) fn apply_price(&mut self, price: PricedCost<'_>) {
        self.catalog_cost_usd = Some(price.usd);
        self.gross_catalog_cost_usd = price.gross_usd;
        self.complimentary_discount_usd = price.discount_usd();
        self.cost_basis_model = price.basis_model.map(str::to_owned);
        self.cost_basis = Some(price.basis);
        self.tier_rate_missing = price.tier_rate_missing;
        if price.tier_rate_missing {
            tracing::warn!(
                provider = self.provider.as_str(),
                model = self.response_model.as_deref().unwrap_or(&self.model),
                service_tier = self.usage.service_tier.as_deref().unwrap_or_default(),
                "no catalog multiplier for this service tier; priced at the standard rate"
            );
        }
    }

    pub(crate) fn spend_event(&self, model: &str) -> SpendEventRecord {
        SpendEventRecord {
            id: Uuid::new_v4(),
            virtual_key_id: self.caller.virtual_key_id,
            caller: self.caller.caller.clone(),
            host: self.caller.host.clone(),
            billing_mode: self.billing_mode,
            provider: self.provider.into(),
            model: model.to_owned(),
            usage: self.usage.clone(),
            cost_usd: self.cost_usd().unwrap_or(0.0),
            cost_basis: self.cost_basis,
            status_code: self.status_code,
            duration_ms: self.duration_ms,
            created_at: self.ended_at,
            launch_id: self.caller.launch_id.clone(),
            hc_terminal: self.caller.hc_terminal.clone(),
            agent_key: self.caller.agent_key.clone(),
            session_id: self.caller.session_id.clone(),
            trace_id: Some(self.trace_id.clone()),
            details: self.spend_details(),
        }
    }

    pub(crate) fn spend_details(&self) -> SpendEventDetails {
        SpendEventDetails {
            response_model: self.response_model.clone(),
            ttft_ms: self.ttft_ms,
            cost_basis_model: self.cost_basis_model.clone(),
            gross_catalog_cost_usd: self.gross_catalog_cost_usd,
            complimentary_discount_usd: self.complimentary_discount_usd,
            fallback_count: self.fallback_count,
            span_id: Some(self.span_id.clone()).filter(|id| !id.is_empty()),
            estimated_cost_usd: None,
        }
    }

    pub(crate) fn cost_usd(&self) -> Option<f64> {
        self.usage
            .provider_reported_cost_usd
            .or(self.catalog_cost_usd)
    }

    pub(crate) fn effective_cost_basis(&self) -> CostBasis {
        self.cost_basis.unwrap_or_else(|| {
            if self.usage.provider_reported_cost_usd.is_some() {
                CostBasis::ProviderReported
            } else if self.catalog_cost_usd.is_some() {
                CostBasis::Catalog
            } else if self.status_code >= 400 && !self.usage.has_priceable_usage() {
                CostBasis::NotApplicable
            } else {
                CostBasis::Unknown
            }
        })
    }
}

impl SpendEventRecord {
    pub(crate) fn is_unpriced(&self) -> bool {
        match self.cost_basis {
            Some(CostBasis::Unknown) => true,
            Some(_) => false,
            None => {
                self.cost_usd == 0.0
                    && [
                        self.usage.input_tokens,
                        self.usage.cached_input_tokens,
                        self.usage.cache_read_tokens,
                        self.usage.cache_write_tokens,
                        self.usage.output_tokens,
                        self.usage.reasoning_tokens,
                    ]
                    .into_iter()
                    .any(|count| count > 0)
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpendSummaryRow {
    pub caller: String,
    pub provider: String,
    pub billing_mode: String,
    pub total_cost_usd: f64,
    pub total_input_tokens: i64,
    pub total_output_tokens: i64,
    pub request_count: i64,
    #[serde(default)]
    pub unpriced_request_count: i64,
}

/// One UTC day of spend for a provider and billing mode.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DailySpendRow {
    /// UTC calendar day, formatted `YYYY-MM-DD`.
    pub day: String,
    pub provider: String,
    pub billing_mode: String,
    pub cost_usd: f64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub request_count: i64,
    #[serde(default)]
    pub unpriced_request_count: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::ModelCatalog;
    use crate::parsers::price_subscription_usage;
    use crate::types::Provider;
    use chrono::Utc;
    use std::path::Path;

    #[test]
    fn wonder_contributor_uses_the_standard_wonder_rate_for_subscription_estimates()
    -> Result<(), GatewayError> {
        let catalog = ModelCatalog::from_file(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json"),
        )?;
        let usage = NormalizedUsage {
            input_tokens: 1_800,
            cached_input_tokens: 600,
            output_tokens: 350,
            ..Default::default()
        };
        let now = Utc::now();
        let alias = "muse-wonder-1.0-contributor";
        let price = price_subscription_usage(&catalog, Provider::Meta, alias, &usage, now)
            .ok_or_else(|| GatewayError::Internal("missing Wonder estimate".to_owned()))?;
        assert!((price.usd - 0.01192).abs() < 1e-12);
        assert_eq!(price.basis, CostBasis::ApiEquivalent);
        assert_eq!(price.basis_model, Some("muse-wonder-1.0"));
        assert!(catalog.price_usage(alias, &usage, now).is_none());
        assert!(
            price_subscription_usage(
                &catalog,
                Provider::Meta,
                "muse-wonder-full-1.0-contributor",
                &usage,
                now
            )
            .is_none()
        );
        assert!(price_subscription_usage(&catalog, Provider::Google, alias, &usage, now).is_none());
        Ok(())
    }

    #[test]
    fn unobserved_usage_is_unpriced_but_a_reported_zero_is_known() -> Result<(), GatewayError> {
        let catalog = ModelCatalog::from_file(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json"),
        )?;
        let model = "muse-wonder-1.0";
        let now = Utc::now();
        assert!(
            catalog
                .price_usage(model, &NormalizedUsage::default(), now)
                .is_none()
        );
        let usage = NormalizedUsage {
            provider_reported_cost_usd: Some(0.0),
            ..Default::default()
        };
        let price = catalog
            .price_usage(model, &usage, now)
            .ok_or_else(|| GatewayError::Internal("missing reported zero".to_owned()))?;
        assert_eq!(price.basis, CostBasis::ProviderReported);
        assert_eq!(price.usd, 0.0);
        Ok(())
    }
}
