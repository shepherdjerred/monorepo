//! Prices for models that are not billed by text tokens.

use super::TextPricing;
use crate::types::NormalizedUsage;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePricing {
    pub per_image: f64,
    pub input_per_million_tokens: f64,
}

impl ImagePricing {
    pub(super) fn cost_usd(&self, usage: &NormalizedUsage) -> f64 {
        (usage.image_count as f64) * self.per_image
            + (usage.input_tokens as f64) * self.input_per_million_tokens / 1_000_000.0
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDurationPricing {
    pub per_hour_usd: f64,
    pub min_billable_seconds: Option<f64>,
}

impl AudioDurationPricing {
    pub(super) fn cost_usd(&self, usage: &NormalizedUsage) -> Option<f64> {
        let seconds = usage.audio_duration_seconds?;
        if seconds == 0.0 {
            return Some(0.0);
        }
        let billed = seconds.max(self.min_billable_seconds.unwrap_or(0.0));
        Some(billed / 3600.0 * self.per_hour_usd)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioGenerationPricing {
    pub per_million_input_chars: Option<f64>,
    pub audio_output_per_million_tokens: Option<f64>,
    pub text_input_per_million_tokens: Option<f64>,
}

impl AudioGenerationPricing {
    /// `None` when the usage this model is billed by was not reported. A speech response is plain
    /// audio unless the client asked for events, so its token counts are often missing.
    pub(super) fn cost_usd(&self, usage: &NormalizedUsage) -> Option<f64> {
        let term = |count: u64, rate: Option<f64>| rate.map(|rate| (count as f64) * rate);
        let total = if let Some(chars) = term(usage.input_chars, self.per_million_input_chars) {
            chars
        } else {
            if usage.output_tokens == 0 {
                return None;
            }
            // Everything a speech model outputs is audio, whether or not it is itemized.
            term(usage.input_tokens, self.text_input_per_million_tokens)?
                + term(usage.output_tokens, self.audio_output_per_million_tokens)?
        };
        Some(total / 1_000_000.0)
    }
}

/// Unscaled (per-1M) audio token cost for a turn.
pub(super) struct AudioCost {
    pub(super) input: f64,
    pub(super) output: f64,
}

impl AudioCost {
    /// Returns `None` when the turn reports audio tokens the model has no audio rate for, so the
    /// turn is left unpriced rather than billed at a text rate.
    pub(super) fn compute(pricing: &TextPricing, usage: &NormalizedUsage) -> Option<Self> {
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
    use crate::catalog::ModelCatalog;
    use crate::types::{GatewayError, NormalizedUsage};
    use chrono::Utc;
    use serde_json::json;

    fn priced(provider: &str, usage: &NormalizedUsage) -> Result<Option<f64>, GatewayError> {
        let catalog = ModelCatalog::from_json_str(
            &json!({"m": {"id": "m", "provider": provider, "displayName": "M", "status": "current",
                "pricing": {"modality": "text", "input": 10.0, "cachedInput": 1.0, "cacheWrite": 20.0,
                    "output": 100.0, "longContextSurcharge": {"thresholdInputTokens": 1000,
                        "inputMultiplier": 2.0, "outputMultiplier": 1.0}}}})
            .to_string(),
        )?;
        Ok(catalog.compute_cost_usd("m", usage, Utc::now()))
    }

    #[test]
    fn audio_is_priced_by_time_characters_or_tokens() -> Result<(), GatewayError> {
        let entry = |pricing: serde_json::Value| {
            ModelCatalog::from_json_str(
                &json!({"m": {"id": "m", "provider": "groq", "displayName": "M",
                    "status": "current", "pricing": pricing}})
                .to_string(),
            )
        };
        let usage = NormalizedUsage::default;
        let seconds = |seconds| NormalizedUsage {
            audio_duration_seconds: Some(seconds),
            ..usage()
        };
        let timed = entry(json!({"modality": "audio_duration", "perHourUsd": 3.6,
            "minBillableSeconds": 10}))?;
        let cost = |catalog: &ModelCatalog, usage: &NormalizedUsage| {
            catalog
                .price_usage("m", usage, Utc::now())
                .map(|price| (price.usd * 1e9).round())
        };
        assert_eq!(cost(&timed, &seconds(20.0)), Some(2e7));
        assert_eq!(cost(&timed, &seconds(1.0)), Some(1e7), "minimum charge");
        assert_eq!(cost(&timed, &seconds(0.0)), Some(0.0));
        assert_eq!(cost(&timed, &usage()), None);

        let chars = NormalizedUsage {
            input_chars: 1000,
            ..usage()
        };
        let tokens = NormalizedUsage {
            input_tokens: 100,
            output_tokens: 1000,
            ..chars.clone()
        };
        let by_token = entry(json!({"modality": "audio_generation",
            "textInputPerMillionTokens": 0.6, "audioOutputPerMillionTokens": 12}))?;
        assert_eq!(cost(&by_token, &tokens), Some(12_060_000.0));
        assert_eq!(cost(&by_token, &chars), None, "characters are not tokens");
        let by_char = entry(json!({"modality": "audio_generation", "perMillionInputChars": 15}))?;
        assert_eq!(cost(&by_char, &chars), Some(1.5e7));

        let free = entry(json!({"modality": "free"}))?;
        assert_eq!(cost(&free, &usage()), Some(0.0));
        Ok(())
    }

    #[test]
    fn cache_writes_are_part_of_openai_input_and_beside_anthropic_input() -> Result<(), GatewayError>
    {
        let usage = NormalizedUsage {
            input_tokens: 1000,
            cached_input_tokens: 200,
            cache_write_tokens: 300,
            ..NormalizedUsage::default()
        };
        // 500 at $10, 200 at $1, 300 at $20, all under the surcharge threshold.
        let openai = priced("openai", &usage)?.unwrap_or_default();
        assert!((openai - 0.0112).abs() < 1e-12, "{openai}");
        // 800 at $10, 200 at $1, 300 at $20, and 1,300 tokens double the input rate.
        let anthropic = priced("anthropic", &usage)?.unwrap_or_default();
        assert!((anthropic - 0.0284).abs() < 1e-12, "{anthropic}");
        Ok(())
    }
}
