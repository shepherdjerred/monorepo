use super::*;
use std::path::PathBuf;

#[test]
fn loads_monorepo_catalog_and_computes_cost() -> Result<(), GatewayError> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
    let catalog = ModelCatalog::from_file(&path)?;
    assert!(catalog.len() > 10);
    let now = Utc::now();

    let usage = NormalizedUsage {
        input_tokens: 1000,
        cached_input_tokens: 200,
        output_tokens: 500,
        ..Default::default()
    };
    let val = catalog
        .compute_cost_usd("gpt-6-luna", &usage, now)
        .unwrap_or_default();
    assert!((val - 0.000332).abs() < 1e-12);

    // Free modality prices as Catalog $0.00 even with zero reported tokens.
    let empty = NormalizedUsage::default();
    let free = catalog
        .price_usage("omni-moderation-latest", &empty, now)
        .ok_or_else(|| GatewayError::Internal("missing free price".to_owned()))?;
    assert_eq!((free.basis, free.usd), (CostBasis::Catalog, 0.0));
    assert_eq!(
        catalog.compute_cost_usd("omni-moderation-2024-09-26", &empty, now),
        Some(0.0)
    );
    for tier in ["incentivized-tier", "incentivized"] {
        let u = NormalizedUsage {
            service_tier: Some(tier.to_owned()),
            ..usage.clone()
        };
        assert_eq!(catalog.compute_cost_usd("gpt-6-luna", &u, now), Some(0.0));
        let searched = NormalizedUsage {
            web_search_requests: 2,
            ..u
        };
        assert_eq!(
            catalog.compute_cost_usd("gpt-6-luna", &searched, now),
            Some(0.02)
        );
    }
    let flex = NormalizedUsage {
        input_tokens: 100_000,
        service_tier: Some("flex".to_owned()),
        ..empty.clone()
    };
    assert!(
        catalog
            .compute_cost_usd("gpt-6-astra", &flex, now)
            .is_some_and(|c| (c - 0.5).abs() < 1e-12)
    );
    let untiered = catalog
        .price_usage("gpt-6.3-astra", &flex, now)
        .ok_or_else(|| GatewayError::Internal("missing standard price".to_owned()))?;
    assert!(untiered.tier_rate_missing && (untiered.usd - 0.8).abs() < 1e-12);
    assert!(matches!(
        catalog.get("whisper-large-v3").map(|e| &e.pricing),
        Some(ModelPricing::AudioDuration(AudioDurationPricing { per_hour_usd, min_billable_seconds: Some(10.0) }))
            if (*per_hour_usd - 0.111).abs() < 1e-12
    ));
    assert!(matches!(
        catalog.get("gpt-4o-mini-tts").map(|e| &e.pricing),
        Some(ModelPricing::AudioGeneration(AudioGenerationPricing {
            text_input_per_million_tokens: Some(0.6),
            audio_output_per_million_tokens: Some(12.0),
            ..
        }))
    ));
    let ttl: CacheWriteByTtl = serde_json::from_value(serde_json::json!({"30m": 2.5, "12h": 4.0}))
        .map_err(|e| GatewayError::Internal(e.to_string()))?;
    assert_eq!((ttl.thirty_m, ttl.twelve_h), (Some(2.5), Some(4.0)));
    let groq = NormalizedUsage {
        input_tokens: 1_000_000,
        cached_input_tokens: 500_000,
        output_tokens: 1_000_000,
        ..empty
    };
    assert!(
        catalog
            .compute_cost_usd("openai/gpt-oss-120b", &groq, now)
            .is_some_and(|c| (c - (0.5 * 0.33 + 0.5 * 0.17 + 0.71)).abs() < 1e-12)
    );
    for target in ["nonexistent", "child"] {
        let raw = serde_json::json!({"child":{"id":"child","provider":"meta","displayName":"C","status":"current","pricingOnly":true,"apiEquivalentModel":target,"pricing":{"modality":"text","input":1.0,"output":2.0}}});
        assert!(ModelCatalog::from_json_str(&raw.to_string()).is_err());
    }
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
