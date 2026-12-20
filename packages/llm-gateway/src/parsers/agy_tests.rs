use super::*;
use crate::catalog::ModelCatalog;
use crate::metrics::GatewayMetrics;
use crate::parsers::parse_http_exchange;
use crate::types::{AgyQuotaShape, CostBasis};
use serde_json::json;
use std::collections::HashMap;

#[test]
fn parses_agy_stream_generate_content_sse() -> Result<(), Box<dyn std::error::Error>> {
    let req_headers = HashMap::new();
    let mut resp_headers = HashMap::new();
    resp_headers.insert("content-type".to_owned(), "text/event-stream".to_owned());

    let req_body = br#"{"model":"gemini-2.5-pro","project":"proj-1","request":{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}}"#;
    let sse_body = concat!(
        "data: {\"response\":{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hello\"}]}}],\"usageMetadata\":{\"promptTokenCount\":900,\"candidatesTokenCount\":10,\"thoughtsTokenCount\":50,\"totalTokenCount\":960},\"modelVersion\":\"gemini-2.5-pro-preview-06-05\"}}\n\n",
        "data: {\"response\":{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\" world\"}]}}],\"usageMetadata\":{\"promptTokenCount\":900,\"candidatesTokenCount\":140,\"thoughtsTokenCount\":180,\"cachedContentTokenCount\":300,\"totalTokenCount\":1220},\"modelVersion\":\"gemini-2.5-pro-preview-06-05\"}}\n\n"
    );

    let t0 = Utc::now();
    let ex = HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:streamGenerateContent?alt=sse",
        status_code: 200,
        request_headers: &req_headers,
        response_headers: &resp_headers,
        request_body: req_body,
        response_body: sse_body.as_bytes(),
        caller_host: "macbook",
        started_at: t0,
        ended_at: t0 + chrono::Duration::milliseconds(300),
    };

    let parsed = parse_http_exchange(&ex);
    assert!(parsed.agy_quota_response.is_none());
    let turn = parsed.turn.ok_or("expected agy turn")?;
    assert_eq!(turn.provider, Provider::Google);
    assert_eq!(turn.model, "gemini-2.5-pro");
    assert_eq!(
        turn.response_model.as_deref(),
        Some("gemini-2.5-pro-preview-06-05")
    );
    assert_eq!(turn.usage.input_tokens, 900);
    assert_eq!(turn.usage.cached_input_tokens, 300);
    assert_eq!(turn.usage.reasoning_tokens, 180);
    assert_eq!(turn.usage.output_tokens, 320);
    assert_eq!(turn.usage.total_tokens, 1220);

    // Thinking-level model names price as their base catalog model.
    let catalog = crate::catalog::ModelCatalog::from_file(
        &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../llm-models/src/catalog.json"),
    )?;
    let mut leveled = turn;
    leveled.model = "claude-opus-5-5-medium".to_owned();
    let base_cost = catalog.compute_cost_usd("claude-opus-5-5", &leveled.usage, leveled.ended_at);
    assert!(base_cost.is_some_and(|cost| cost > 0.0));
    assert_eq!(
        crate::parsers::price_captured_turn(&catalog, &leveled),
        base_cost
    );
    Ok(())
}

#[test]
fn catalog_model_id_strips_thinking_level_suffixes() {
    assert_eq!(
        catalog_model_id("claude-opus-5-5-medium"),
        "claude-opus-5-5"
    );
    assert_eq!(catalog_model_id("gemini-4-neon-high"), "gemini-4-neon");
    assert_eq!(
        catalog_model_id("gemini-3.5-flash-lite"),
        "gemini-3.5-flash-lite"
    );
}

#[test]
fn prices_documented_effort_slugs_without_rewriting_observed_models()
-> Result<(), Box<dyn std::error::Error>> {
    let catalog = ModelCatalog::from_file(
        &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../llm-models/src/catalog.json"),
    )?;
    let headers = HashMap::new();
    let now = chrono::DateTime::parse_from_rfc3339("2026-12-20T00:00:00Z")?.with_timezone(&Utc);
    let cases = [
        (
            Some("gemini-4-hydrogen-medium"),
            Some("unknown-version"),
            "gemini-4-hydrogen-medium",
            Some(("gemini-4-hydrogen", 0.000_393)),
        ),
        (
            Some("gemini-4-neon-high"),
            Some("gemini-4-neon"),
            "gemini-4-neon-high",
            Some(("gemini-4-neon", 0.000_786)),
        ),
        (
            Some("gemini-4-hydrogen-medium"),
            Some("models/gemini-4-carbon-low"),
            "gemini-4-hydrogen-medium",
            Some(("gemini-4-carbon", 0.001_048)),
        ),
        (
            None,
            Some("gemini-4-carbon-medium"),
            "gemini-4-carbon-medium",
            Some(("gemini-4-carbon", 0.001_048)),
        ),
        (
            Some("gemini-4-carbon-xhigh"),
            None,
            "gemini-4-carbon-xhigh",
            None,
        ),
    ];
    for (request, response, observed, expected_price) in cases {
        let request_body = json!({ "model": request }).to_string();
        let response_body = json!({
            "modelVersion": response,
            "usageMetadata": {
                "promptTokenCount": 100,
                "cachedContentTokenCount": 40,
                "candidatesTokenCount": 30,
                "thoughtsTokenCount": 10,
                "totalTokenCount": 140
            }
        })
        .to_string();
        let mut turn = parse_http_exchange(&HttpExchange {
            host: "daily-cloudcode-pa.googleapis.com",
            method: "POST",
            path: "/v1internal:generateContent",
            status_code: 200,
            request_headers: &headers,
            response_headers: &headers,
            request_body: request_body.as_bytes(),
            response_body: response_body.as_bytes(),
            caller_host: "test-host",
            started_at: now,
            ended_at: now,
        })
        .turn
        .ok_or("expected Antigravity turn")?;
        turn.price_subscription(Some(&catalog));
        assert_eq!(turn.model, observed);
        assert_eq!(turn.response_model.as_deref(), response);
        assert_eq!(turn.usage.input_tokens, 100);
        assert_eq!(turn.usage.cached_input_tokens, 40);
        let spend = turn.spend_event(&turn.model);
        assert_eq!(spend.model, observed);
        if let Some((basis_model, usd)) = expected_price {
            assert_eq!(turn.cost_basis_model.as_deref(), Some(basis_model));
            assert_eq!(spend.cost_basis, Some(CostBasis::ApiEquivalent));
            assert!((spend.cost_usd - usd).abs() < 1e-12, "{observed}");
        } else {
            assert_eq!(turn.catalog_cost_usd, None);
            assert_eq!(turn.cost_basis_model, None);
            assert_eq!(spend.cost_basis, Some(CostBasis::Unknown));
        }
    }
    Ok(())
}

#[test]
fn parses_agy_quota_summary_and_load_code_assist() -> Result<(), Box<dyn std::error::Error>> {
    let headers = HashMap::new();
    let t0 = Utc::now();

    let quota_body = br#"{
            "groups":[
                {"name":"Gemini Models","buckets":[
                    {"window":"5h","remaining_fraction":0.625,"reset_time":"2026-12-16T11:00:00Z"},
                    {"window":"weekly","remaining_fraction":0.85,"reset_time":"2026-12-23T00:00:00Z"}
                ]},
                {"name":"Claude and GPT models","buckets":[
                    {"window":"5h","remainingFraction":0.2,"resetTime":"2026-12-16T12:00:00Z"},
                    {"window":"weekly","remaining_fraction":0.4,"reset_time":"2026-12-23T00:00:00Z"}
                ]}
            ]
        }"#;
    let q_ex = HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:retrieveUserQuotaSummary",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: b"{}",
        response_body: quota_body,
        caller_host: "macbook",
        started_at: t0,
        ended_at: t0,
    };
    let q_parsed = parse_http_exchange(&q_ex);
    assert_eq!(
        q_parsed.agy_quota_response.map(|response| response.shape),
        Some(AgyQuotaShape::GroupedQuota)
    );
    assert_eq!(q_parsed.quotas.len(), 1);
    let q = &q_parsed.quotas[0];
    assert_eq!(q.provider, Provider::Google.into());
    assert_eq!(
        q.windows
            .iter()
            .map(|w| w.window_id.as_str())
            .collect::<Vec<_>>(),
        vec![
            "antigravity-gemini-5h",
            "antigravity-gemini-weekly",
            "antigravity-3p-5h",
            "antigravity-3p-weekly",
        ]
    );
    assert!((q.windows[0].used_percent - 37.5).abs() < 1e-6);
    assert!((q.windows[1].used_percent - 15.0).abs() < 1e-6);
    assert!((q.windows[2].used_percent - 80.0).abs() < 1e-6);
    assert!((q.windows[3].used_percent - 60.0).abs() < 1e-6);

    let pooled_body = br#"{"buckets":[
            {"model":"gemini-3","window":"5h","remainingFraction":0.5,"resetTime":"2026-12-20T03:00:00Z"},
            {"pool":"3p","window":"weekly","remaining_fraction":0.25,"reset_time":"2026-12-20T19:00:00Z"}
        ]}"#;
    let pooled = parse_http_exchange(&HttpExchange {
        response_body: pooled_body,
        ..q_ex.clone()
    });
    assert_eq!(
        pooled.quotas[0]
            .windows
            .iter()
            .map(|w| w.window_id.as_str())
            .collect::<Vec<_>>(),
        vec!["antigravity-gemini-5h", "antigravity-3p-weekly"]
    );

    let unknown = parse_http_exchange(&HttpExchange {
        response_body: br#"{"buckets":[{"pool":"kimi","window":"5h","remainingFraction":0.5}]}"#,
        ..q_ex.clone()
    });
    assert!(unknown.quotas.is_empty());

    let collapsed = parse_http_exchange(&HttpExchange {
        response_body: br#"{"5h":{"remainingFraction":0.625},"weekly":{"remainingFraction":0.85}}"#,
        ..q_ex.clone()
    });
    assert!(collapsed.quotas.is_empty());

    let lca_body = br#"{"paidTier":{"id":"g1-pro-tier","name":"Google AI Pro"},"availableCredits":[{"creditType":"GOOGLE_ONE_AI","creditAmount":"1200"}]}"#;
    let lca_ex = HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:loadCodeAssist",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: b"{}",
        response_body: lca_body,
        caller_host: "macbook",
        started_at: t0,
        ended_at: t0,
    };
    let lca_parsed = parse_http_exchange(&lca_ex);
    assert_eq!(
        lca_parsed.agy_quota_response.map(|response| response.shape),
        Some(AgyQuotaShape::PlanMetadata)
    );
    assert_eq!(lca_parsed.quotas.len(), 1);
    assert_eq!(
        lca_parsed.quotas[0].plan_tier.as_deref(),
        Some("Google AI Pro")
    );
    assert_eq!(
        lca_parsed.quotas[0].credits_balance.as_deref(),
        Some("1200")
    );
    Ok(())
}

#[test]
fn observes_model_quota_shape_without_publishing_a_snapshot()
-> Result<(), Box<dyn std::error::Error>> {
    let headers = HashMap::new();
    let now = Utc::now();
    let exchange = HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:fetchAvailableModels?project=opaque-test-project",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: b"{}",
        response_body: br#"{
            "models": {
                "opaque-test-model": {
                    "quotaInfo": {"remainingFraction": 0.9753, "resetTime": "opaque-test-timestamp"}
                }
            }
        }"#,
        caller_host: "opaque-test-host",
        started_at: now,
        ended_at: now,
    };

    let parsed = parse_http_exchange(&exchange);
    assert!(parsed.turn.is_none());
    assert!(parsed.quotas.is_empty());
    let metrics = GatewayMetrics::new();
    metrics.record_agy_quota_response(parsed.agy_quota_response.ok_or("expected response shape")?);
    let throttled = parse_http_exchange(&HttpExchange {
        status_code: 429,
        response_body: b"opaque-test-error",
        ..exchange.clone()
    });
    metrics.record_agy_quota_response(throttled.agy_quota_response.ok_or("expected error shape")?);
    let unknown = parse_http_exchange(&HttpExchange {
        path: "/v1internal:opaque-test-rpc",
        ..exchange
    });
    assert!(unknown.agy_quota_response.is_none());

    let output = metrics.render_metrics()?;
    assert!(output.contains(concat!(
        "gateway_antigravity_quota_responses_total",
        "{rpc=\"FetchAvailableModels\",status=\"Success\",shape=\"ModelQuotaInfo\"} 1"
    )));
    assert!(output.contains(concat!(
        "gateway_antigravity_quota_responses_total",
        "{rpc=\"FetchAvailableModels\",status=\"RateLimited\",shape=\"NonObject\"} 1"
    )));
    assert!(!output.contains("opaque-test"));
    assert!(!output.contains("0.9753"));
    Ok(())
}

#[test]
fn parses_live_retrieve_user_quota_summary_display_name_and_bucket_id()
-> Result<(), Box<dyn std::error::Error>> {
    let headers = HashMap::new();
    let now = Utc::now();
    let live_shape = br#"{
        "groups": [
            {
                "displayName": "Gemini Models",
                "buckets": [
                    {
                        "bucketId": "gemini-weekly",
                        "displayName": "Weekly Limit Remaining",
                        "window": "weekly",
                        "remainingFraction": 0.96,
                        "resetTime": "2026-12-27T19:56:45Z"
                    },
                    {
                        "bucketId": "gemini-5h",
                        "displayName": "Five Hour Limit Remaining",
                        "window": "5h",
                        "remainingFraction": 0.875,
                        "resetTime": "2026-12-21T00:21:22Z"
                    }
                ]
            },
            {
                "displayName": "Claude and GPT models",
                "buckets": [
                    {
                        "bucketId": "3p-weekly",
                        "displayName": "Weekly Limit Remaining",
                        "window": "weekly",
                        "remainingFraction": 1
                    },
                    {
                        "bucketId": "3p-5h",
                        "displayName": "Five Hour Limit Remaining",
                        "window": "5h",
                        "remainingFraction": 1
                    }
                ]
            }
        ]
    }"#;
    let parsed = parse_http_exchange(&HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:retrieveUserQuotaSummary",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: b"{}",
        response_body: live_shape,
        caller_host: "jerred-desktop",
        started_at: now,
        ended_at: now,
    });
    assert_eq!(
        parsed.agy_quota_response.map(|response| response.shape),
        Some(AgyQuotaShape::GroupedQuota)
    );
    assert_eq!(parsed.quotas.len(), 1);
    let q = &parsed.quotas[0];
    assert_eq!(q.provider, Provider::Google.into());
    assert_eq!(q.host, "jerred-desktop");
    assert_eq!(
        q.windows
            .iter()
            .map(|w| w.window_id.as_str())
            .collect::<Vec<_>>(),
        vec![
            "antigravity-gemini-weekly",
            "antigravity-gemini-5h",
            "antigravity-3p-weekly",
            "antigravity-3p-5h",
        ]
    );
    assert!((q.windows[0].used_percent - 4.0).abs() < 1e-6);
    assert!((q.windows[1].used_percent - 12.5).abs() < 1e-6);
    assert!((q.windows[2].used_percent - 0.0).abs() < 1e-6);
    assert!(q.windows[2].resets_at.is_none());
    assert!((q.windows[3].used_percent - 0.0).abs() < 1e-6);
    Ok(())
}

#[tokio::test]
async fn load_code_assist_plan_tier_survives_quota_summary_windows()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::db::MemoryStore;
    use crate::types::GatewayStore;

    let headers = HashMap::new();
    let t0 = Utc::now();
    let t1 = t0 + chrono::Duration::seconds(1);
    let lca = parse_http_exchange(&HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:loadCodeAssist",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: b"{}",
        response_body: br#"{"paidTier":{"id":"g1-ultra-tier","name":"Google AI Ultra"}}"#,
        caller_host: "jerred-desktop",
        started_at: t0,
        ended_at: t0,
    });
    let summary = parse_http_exchange(&HttpExchange {
        host: "daily-cloudcode-pa.googleapis.com",
        method: "POST",
        path: "/v1internal:retrieveUserQuotaSummary",
        status_code: 200,
        request_headers: &headers,
        response_headers: &headers,
        request_body: b"{}",
        response_body: br#"{"groups":[{"displayName":"Gemini Models","buckets":[{"bucketId":"gemini-5h","window":"5h","remainingFraction":0.88,"resetTime":"2026-12-21T00:21:22Z"}]}]}"#,
        caller_host: "jerred-desktop",
        started_at: t1,
        ended_at: t1,
    });

    let store = MemoryStore::new();
    for q in lca.quotas.into_iter().chain(summary.quotas) {
        store.upsert_quota_snapshot(q).await?;
    }
    let quotas = store.list_quotas().await?;
    assert_eq!(quotas.len(), 1);
    assert_eq!(quotas[0].plan_tier.as_deref(), Some("Google AI Ultra"));
    assert_eq!(quotas[0].windows.len(), 1);
    assert_eq!(quotas[0].windows[0].window_id, "antigravity-gemini-5h");
    Ok(())
}
