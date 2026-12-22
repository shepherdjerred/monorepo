use crate::types::{CostBasis, GatewayError, NormalizedUsage, Provider};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LongContextSurcharge {
    pub threshold_input_tokens: u64,
    pub input_multiplier: f64,
    pub output_multiplier: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheWriteByTtl {
    #[serde(rename = "5m")]
    pub five_m: Option<f64>,
    #[serde(rename = "1h")]
    pub one_h: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerToolPricing {
    pub web_search_per_request: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPricing {
    pub input: f64,
    pub cached_input: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    pub cache_write_by_ttl: Option<CacheWriteByTtl>,
    pub output: f64,
    /// USD per 1M audio input tokens (Realtime models).
    pub audio_input: Option<f64>,
    /// USD per 1M cached audio input tokens (Realtime models).
    pub cached_audio_input: Option<f64>,
    /// USD per 1M audio output tokens (Realtime models).
    pub audio_output: Option<f64>,
    pub long_context_surcharge: Option<LongContextSurcharge>,
    pub service_tier_multipliers: Option<HashMap<String, f64>>,
    pub server_tool_pricing: Option<ServerToolPricing>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "modality", rename_all = "lowercase")]
pub enum ModelPricing {
    Text(Box<TextPricing>),
    Image {
        #[serde(flatten)]
        _extra: serde_json::Value,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PricingPeriod {
    pub effective_from: Option<String>,
    pub effective_until: Option<String>,
    pub pricing: ModelPricing,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub provider: Provider,
    pub display_name: String,
    pub status: String,
    #[serde(default)]
    pub pricing_only: Option<bool>,
    pub pricing_aliases: Option<Vec<String>>,
    pub pricing: ModelPricing,
    #[serde(default)]
    pub pricing_periods: Option<Vec<PricingPeriod>>,
}

#[derive(Debug, Clone)]
pub struct ModelCatalog {
    entries: HashMap<String, ModelEntry>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PricedCost<'a> {
    pub usd: f64,
    pub basis: CostBasis,
    pub basis_model: Option<&'a str>,
}

impl<'a> PricedCost<'a> {
    pub(crate) fn with_api_equivalent_model(mut self, model: &'a str) -> Self {
        if self.basis == CostBasis::Catalog {
            self.basis = CostBasis::ApiEquivalent;
            self.basis_model = Some(model);
        }
        self
    }
}

impl ModelCatalog {
    pub fn from_file(path: &Path) -> Result<Self, GatewayError> {
        let raw = fs::read_to_string(path).map_err(|err| {
            GatewayError::Config(format!("failed to read catalog {}: {err}", path.display()))
        })?;
        Self::from_json_str(&raw)
    }

    pub fn from_json_str(raw: &str) -> Result<Self, GatewayError> {
        let entries: HashMap<String, ModelEntry> = serde_json::from_str(raw)
            .map_err(|err| GatewayError::Config(format!("invalid catalog JSON: {err}")))?;
        if entries.is_empty() {
            return Err(GatewayError::Config("catalog JSON is empty".to_owned()));
        }
        let mut ids: HashSet<_> = entries.keys().map(String::as_str).collect();
        for (id, entry) in &entries {
            if id != &entry.id {
                return Err(GatewayError::Config(format!(
                    "catalog key {id:?} does not match model ID {:?}",
                    entry.id
                )));
            }
            if let Some(aliases) = &entry.pricing_aliases
                && (aliases.is_empty()
                    || aliases
                        .iter()
                        .any(|alias| alias.is_empty() || !ids.insert(alias)))
            {
                return Err(GatewayError::Config(format!(
                    "invalid or duplicate pricing aliases for {id}"
                )));
            }
        }
        Ok(Self { entries })
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[must_use]
    pub fn get(&self, model_id: &str) -> Option<&ModelEntry> {
        self.entries.get(model_id)
    }

    pub(crate) fn pricing_entry(&self, model_id: &str) -> Option<&ModelEntry> {
        self.get(model_id).or_else(|| {
            self.entries.values().find(|entry| {
                entry
                    .pricing_aliases
                    .as_ref()
                    .is_some_and(|aliases| aliases.iter().any(|alias| alias == model_id))
            })
        })
    }

    #[must_use]
    pub fn resolve_pricing<'a>(
        &'a self,
        entry: &'a ModelEntry,
        at: DateTime<Utc>,
    ) -> &'a ModelPricing {
        if let Some(periods) = &entry.pricing_periods {
            for period in periods {
                let start_ok = match &period.effective_from {
                    None => true,
                    Some(raw) => DateTime::parse_from_rfc3339(raw)
                        .map(|ts| at >= ts.with_timezone(&Utc))
                        .unwrap_or(false),
                };
                let end_ok = match &period.effective_until {
                    None => true,
                    Some(raw) => DateTime::parse_from_rfc3339(raw)
                        .map(|ts| at < ts.with_timezone(&Utc))
                        .unwrap_or(false),
                };
                if start_ok && end_ok {
                    return &period.pricing;
                }
            }
        }
        &entry.pricing
    }

    pub(crate) fn price_usage(
        &self,
        model_id: &str,
        usage: &NormalizedUsage,
        at: DateTime<Utc>,
    ) -> Option<PricedCost<'_>> {
        let basis = if usage.provider_reported_cost_usd.is_some() {
            CostBasis::ProviderReported
        } else if usage.has_priceable_usage() {
            CostBasis::Catalog
        } else {
            return None;
        };
        Some(PricedCost {
            usd: self.compute_cost_usd(model_id, usage, at)?,
            basis,
            basis_model: None,
        })
    }

    #[must_use]
    pub fn compute_cost_usd(
        &self,
        model_id: &str,
        usage: &NormalizedUsage,
        at: DateTime<Utc>,
    ) -> Option<f64> {
        if let Some(reported) = usage.provider_reported_cost_usd {
            return Some(reported);
        }
        let entry = self.pricing_entry(model_id)?;
        let pricing = match self.resolve_pricing(entry, at) {
            ModelPricing::Text(text) => text,
            ModelPricing::Image { .. } => return None,
        };

        let tier_multiplier = match usage.service_tier.as_deref() {
            None | Some("standard") | Some("default") | Some("auto") => 1.0,
            Some(tier) => *pricing.service_tier_multipliers.as_ref()?.get(tier)?,
        };

        let tool_cost = if usage.web_search_requests == 0 {
            0.0
        } else {
            let per_req = pricing
                .server_tool_pricing
                .as_ref()?
                .web_search_per_request?;
            (usage.web_search_requests as f64) * per_req
        };

        let cache_read_price = pricing
            .cache_read
            .or(pricing.cached_input)
            .unwrap_or(pricing.input);
        let cached_input_price = pricing
            .cached_input
            .or_else(|| {
                (entry.provider == Provider::Google)
                    .then_some(pricing.cache_read)
                    .flatten()
            })
            .unwrap_or(pricing.input);
        let flat_write = pricing.cache_write.unwrap_or(pricing.input);

        let (write_tokens, write_cost) =
            if usage.cache_write_5m_tokens > 0 || usage.cache_write_1h_tokens > 0 {
                let p5 = pricing
                    .cache_write_by_ttl
                    .as_ref()
                    .and_then(|b| b.five_m)
                    .unwrap_or(flat_write);
                let p1h = pricing
                    .cache_write_by_ttl
                    .as_ref()
                    .and_then(|b| b.one_h)
                    .unwrap_or(flat_write);
                let total_w = usage.cache_write_5m_tokens + usage.cache_write_1h_tokens;
                let cost_w = (usage.cache_write_5m_tokens as f64) * p5
                    + (usage.cache_write_1h_tokens as f64) * p1h;
                (total_w, cost_w)
            } else {
                (
                    usage.cache_write_tokens,
                    (usage.cache_write_tokens as f64) * flat_write,
                )
            };

        let audio = AudioCost::compute(pricing, usage)?;
        // Audio tokens are subsets of the input/output totals and carry their own rates, so the
        // text rates apply only to what remains.
        let text_input = usage.input_tokens.saturating_sub(usage.audio_input_tokens);
        let text_cached_input = usage
            .cached_input_tokens
            .saturating_sub(usage.cached_audio_input_tokens);
        let text_output = usage
            .output_tokens
            .saturating_sub(usage.audio_output_tokens);
        let uncached_input = text_input.saturating_sub(text_cached_input);
        let billed_input_tokens = usage.input_tokens + usage.cache_read_tokens + write_tokens;

        let (input_mult, output_mult) = match &pricing.long_context_surcharge {
            Some(surcharge) if billed_input_tokens > surcharge.threshold_input_tokens => {
                (surcharge.input_multiplier, surcharge.output_multiplier)
            }
            _ => (1.0, 1.0),
        };

        let token_cost = ((uncached_input as f64) * pricing.input
            + (text_cached_input as f64) * cached_input_price
            + (usage.cache_read_tokens as f64) * cache_read_price
            + write_cost
            + audio.input)
            * input_mult
            + ((text_output as f64) * pricing.output + audio.output) * output_mult;

        Some((token_cost / 1_000_000.0 + tool_cost) * tier_multiplier)
    }
}

/// Unscaled (per-1M) audio token cost for a turn.
struct AudioCost {
    input: f64,
    output: f64,
}

impl AudioCost {
    /// Returns `None` when the turn reports audio tokens the model has no audio rate for, so the
    /// turn is left unpriced rather than billed at a text rate.
    fn compute(pricing: &TextPricing, usage: &NormalizedUsage) -> Option<Self> {
        let cached_audio = usage
            .cached_audio_input_tokens
            .min(usage.audio_input_tokens);
        let uncached_audio = usage.audio_input_tokens - cached_audio;
        // Each rate is required only when the turn has tokens billed at it.
        let uncached_rate = if uncached_audio == 0 {
            0.0
        } else {
            pricing.audio_input?
        };
        let cached_rate = if cached_audio == 0 {
            0.0
        } else {
            pricing.cached_audio_input?
        };
        let input = (uncached_audio as f64) * uncached_rate + (cached_audio as f64) * cached_rate;
        let output = if usage.audio_output_tokens == 0 {
            0.0
        } else {
            (usage.audio_output_tokens as f64) * pricing.audio_output?
        };
        Some(Self { input, output })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn loads_monorepo_catalog_and_computes_cost() -> Result<(), GatewayError> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
        let catalog = ModelCatalog::from_file(&path)?;
        assert!(catalog.len() > 10);

        let usage = NormalizedUsage {
            input_tokens: 1000,
            cached_input_tokens: 200,
            output_tokens: 500,
            ..Default::default()
        };
        let cost = catalog.compute_cost_usd("gpt-6-luna", &usage, Utc::now());
        assert!(cost.is_some());
        let val = cost.unwrap_or_default();
        // 800 * 0.1 + 200 * 0.01 + 500 * 0.5 = 80 + 2 + 250 = 332 / 1e6 = 0.000332
        assert!((val - 0.000332).abs() < 1e-12);
        Ok(())
    }

    #[test]
    fn all_cached_audio_needs_only_the_cached_audio_rate() -> Result<(), GatewayError> {
        let pricing: TextPricing = serde_json::from_value(serde_json::json!({
            "input": 4.0,
            "cachedInput": 0.4,
            "output": 24.0,
            "cachedAudioInput": 0.4,
        }))
        .map_err(|e| GatewayError::Internal(e.to_string()))?;
        let usage = NormalizedUsage {
            input_tokens: 100,
            cached_input_tokens: 100,
            audio_input_tokens: 100,
            cached_audio_input_tokens: 100,
            ..Default::default()
        };
        let audio = AudioCost::compute(&pricing, &usage);
        assert!(
            audio.is_some_and(|cost| (cost.input - 40.0).abs() < 1e-9 && cost.output.abs() < 1e-12)
        );
        let uncached = NormalizedUsage {
            cached_audio_input_tokens: 0,
            ..usage
        };
        assert!(AudioCost::compute(&pricing, &uncached).is_none());
        Ok(())
    }
}
