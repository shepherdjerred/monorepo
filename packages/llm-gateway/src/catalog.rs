use crate::types::{CostBasis, GatewayError, NormalizedUsage, Provider};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

mod modality;
pub use modality::{AudioDurationPricing, AudioGenerationPricing, ImagePricing};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LongContextSurcharge {
    pub threshold_input_tokens: u64,
    pub input_multiplier: f64,
    pub output_multiplier: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheWriteByTtl {
    #[serde(rename = "5m")]
    pub five_m: Option<f64>,
    #[serde(rename = "30m")]
    pub thirty_m: Option<f64>,
    #[serde(rename = "1h")]
    pub one_h: Option<f64>,
    #[serde(rename = "12h")]
    pub twelve_h: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerToolPricing {
    pub web_search_per_request: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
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

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "modality", rename_all = "snake_case")]
pub enum ModelPricing {
    Text(Box<TextPricing>),
    Image(ImagePricing),
    AudioDuration(AudioDurationPricing),
    AudioGeneration(AudioGenerationPricing),
    Free,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PricingPeriod {
    pub effective_from: Option<String>,
    pub effective_until: Option<String>,
    pub pricing: ModelPricing,
}

impl PricingPeriod {
    fn contains(&self, at: DateTime<Utc>) -> bool {
        let parse = |raw: &String| DateTime::parse_from_rfc3339(raw).ok();
        let started = |raw| parse(raw).is_some_and(|from| at >= from);
        let running = |raw| parse(raw).is_some_and(|until| at < until);
        self.effective_from.as_ref().is_none_or(started)
            && self.effective_until.as_ref().is_none_or(running)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub provider: Provider,
    pub display_name: String,
    pub status: String,
    #[serde(default)]
    pub pricing_only: Option<bool>,
    #[serde(default)]
    pub api_equivalent_model: Option<String>,
    pub pricing_aliases: Option<Vec<String>>,
    pub context_window: Option<u64>,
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
    /// Price before a complimentary tier's discount. `None` for a cost the provider reported.
    pub gross_usd: Option<f64>,
    pub basis: CostBasis,
    pub basis_model: Option<&'a str>,
    /// The standard rate stood in for a service tier the catalog has no multiplier for.
    pub tier_rate_missing: bool,
}

impl<'a> PricedCost<'a> {
    pub(crate) fn discount_usd(&self) -> f64 {
        self.gross_usd.map_or(0.0, |gross| gross - self.usd)
    }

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
            if let Some(equiv) = &entry.api_equivalent_model
                && (equiv.is_empty() || equiv == id || !entries.contains_key(equiv))
            {
                return Err(GatewayError::Config(format!(
                    "invalid apiEquivalentModel {equiv:?} for {id}"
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
                if period.contains(at) {
                    return &period.pricing;
                }
            }
        }
        &entry.pricing
    }

    /// Why a stored turn lacks something that its price depends on, if it does.
    pub(crate) fn check_stored_usage(
        &self,
        model_id: &str,
        at: DateTime<Utc>,
    ) -> Result<(), &'static str> {
        let Some(entry) = self.pricing_entry(model_id) else {
            return Ok(());
        };
        match self.resolve_pricing(entry, at) {
            ModelPricing::Image(_) => Err("image counts are not stored"),
            ModelPricing::AudioGeneration(audio) if audio.per_million_input_chars.is_some() => {
                Err("input characters are not stored")
            }
            _ => Ok(()),
        }
    }

    pub(crate) fn entries(&self) -> impl Iterator<Item = &ModelEntry> {
        self.entries.values()
    }

    /// What one token costs less when read from a cache, as `(cached_input, cache_read)`, in USD
    /// at the standard rate.
    pub(crate) fn cache_discounts(&self, model_id: &str, at: DateTime<Utc>) -> Option<(f64, f64)> {
        let entry = self.pricing_entry(model_id)?;
        let ModelPricing::Text(text) = self.resolve_pricing(entry, at) else {
            return None;
        };
        let (cached_input, cache_read) = text.cache_prices(entry.provider);
        let discount = |price: f64| (text.input - price) / 1_000_000.0;
        Some((discount(cached_input), discount(cache_read)))
    }

    /// Whether the catalog price is an API equivalent rather than what this model is billed.
    fn is_equivalent_only(&self, model_id: &str) -> bool {
        self.pricing_entry(model_id)
            .is_some_and(|entry| entry.api_equivalent_model.is_some())
    }

    /// Whether `usage` names a service tier this model has no multiplier for.
    pub(crate) fn lacks_tier_rate(
        &self,
        model_id: &str,
        usage: &NormalizedUsage,
        at: DateTime<Utc>,
    ) -> bool {
        self.pricing_entry(model_id).is_some_and(|entry| {
            matches!(self.resolve_pricing(entry, at), ModelPricing::Text(text)
                if text.tier_multiplier(usage.service_tier.as_deref()).is_none())
        })
    }

    fn is_free(&self, model_id: &str, at: DateTime<Utc>) -> bool {
        self.pricing_entry(model_id)
            .is_some_and(|entry| matches!(self.resolve_pricing(entry, at), ModelPricing::Free))
    }

    pub(crate) fn price_usage(
        &self,
        model_id: &str,
        usage: &NormalizedUsage,
        at: DateTime<Utc>,
    ) -> Option<PricedCost<'_>> {
        let basis = if usage.provider_reported_cost_usd.is_some() {
            CostBasis::ProviderReported
        } else if self.is_equivalent_only(model_id) {
            return None;
        } else if usage.has_priceable_usage() || self.is_free(model_id, at) {
            CostBasis::Catalog
        } else {
            return None;
        };
        let usd = self.compute_cost_usd(model_id, usage, at)?;
        let gross_usd = match basis {
            CostBasis::ProviderReported => None,
            _ if is_complimentary(usage) => {
                let charged = NormalizedUsage {
                    service_tier: None,
                    ..usage.clone()
                };
                self.compute_cost_usd(model_id, &charged, at)
            }
            _ => Some(usd),
        };
        Some(PricedCost {
            usd,
            gross_usd,
            basis,
            basis_model: None,
            tier_rate_missing: basis == CostBasis::Catalog
                && self.lacks_tier_rate(model_id, usage, at),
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
            ModelPricing::Image(image) => return Some(image.cost_usd(usage)),
            ModelPricing::AudioDuration(audio) => return audio.cost_usd(usage),
            ModelPricing::AudioGeneration(audio) => return audio.cost_usd(usage),
            ModelPricing::Free => return Some(0.0),
        };

        // A tier the catalog does not know still costs something, so it must reach the budget.
        let tier_multiplier = pricing
            .tier_multiplier(usage.service_tier.as_deref())
            .unwrap_or(1.0);

        let tool_cost = if usage.web_search_requests == 0 {
            0.0
        } else {
            let per_req = pricing
                .server_tool_pricing
                .as_ref()?
                .web_search_per_request?;
            (usage.web_search_requests as f64) * per_req
        };

        let (cached_input_price, cache_read_price) = pricing.cache_prices(entry.provider);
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
        // OpenAI counts cache writes within the input total; Anthropic reports them beside it.
        let (writes_within_input, writes_beside_input) = if entry.provider == Provider::Openai {
            (write_tokens, 0)
        } else {
            (0, write_tokens)
        };
        let uncached_input = text_input
            .saturating_sub(text_cached_input)
            .saturating_sub(writes_within_input);
        let billed_input_tokens =
            usage.input_tokens + usage.cache_read_tokens + writes_beside_input;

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

        // The complimentary tier covers tokens; tool fees are still charged.
        let tool_multiplier = if is_complimentary(usage) {
            1.0
        } else {
            tier_multiplier
        };
        Some(token_cost / 1_000_000.0 * tier_multiplier + tool_cost * tool_multiplier)
    }
}

impl TextPricing {
    /// USD per 1M tokens, as `(cached_input, cache_read)`.
    fn cache_prices(&self, provider: Provider) -> (f64, f64) {
        let cache_read = self.cache_read.or(self.cached_input).unwrap_or(self.input);
        let google_cache_read = (provider == Provider::Google)
            .then_some(self.cache_read)
            .flatten();
        let cached_input = self
            .cached_input
            .or(google_cache_read)
            .unwrap_or(self.input);
        (cached_input, cache_read)
    }

    /// `None` when the catalog has no multiplier for `tier`.
    fn tier_multiplier(&self, tier: Option<&str>) -> Option<f64> {
        match tier {
            None | Some("standard" | "default" | "auto" | "on_demand") => Some(1.0),
            Some(tier) if COMPLIMENTARY_TIERS.contains(&tier) => Some(0.0),
            Some(tier) => self.service_tier_multipliers.as_ref()?.get(tier).copied(),
        }
    }
}

/// OpenAI's free daily tokens for shared traffic. Its help centre says they do not appear as a cost
/// and that tool use is not included. `incentivized-tier` is how its Usage API labelled them; its
/// API reference does not list either name as a response tier, so a response may never carry one.
/// <https://help.openai.com/en/articles/10306912>
const COMPLIMENTARY_TIERS: [&str; 2] = ["incentivized-tier", "incentivized"];

fn is_complimentary(usage: &NormalizedUsage) -> bool {
    usage
        .service_tier
        .as_deref()
        .is_some_and(|tier| COMPLIMENTARY_TIERS.contains(&tier))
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
mod tests;
