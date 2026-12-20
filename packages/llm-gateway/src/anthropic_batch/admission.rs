use crate::anthropic_batch::ledger::BatchReservationItem;
use crate::anthropic_batch::results::{BatchItemUsage, valid_custom_id};
use crate::catalog::ModelCatalog;
use crate::types::{GatewayError, NormalizedUsage};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

// Scout requests declare a web-search call cap and budget this many input
// tokens per search for search-generated content.
const SEARCH_INPUT_ESTIMATE: u64 = 40_000;
const MAX_BATCH_ITEMS: usize = 100_000;

#[derive(Deserialize)]
struct BatchCreateWire {
    requests: Vec<BatchRequestWire>,
}

#[derive(Deserialize)]
struct BatchRequestWire {
    custom_id: String,
    params: Value,
}

pub(crate) struct BatchAdmission {
    pub(crate) models: HashSet<String>,
    pub(crate) items: Vec<BatchReservationItem>,
    pub(crate) estimated_tokens: u64,
}

impl BatchAdmission {
    pub(crate) fn from_body(
        body: &[u8],
        catalog: &ModelCatalog,
        now: DateTime<Utc>,
    ) -> Result<Self, GatewayError> {
        let wire = serde_json::from_slice::<BatchCreateWire>(body)
            .map_err(|_| bad_request("malformed Anthropic batch create body"))?;
        if wire.requests.is_empty() || wire.requests.len() > MAX_BATCH_ITEMS {
            return Err(bad_request(
                "Anthropic batch requires 1 to 100,000 requests",
            ));
        }
        let mut custom_ids = HashSet::new();
        let mut models = HashSet::new();
        let mut items = Vec::with_capacity(wire.requests.len());
        let mut estimated_tokens = 0_u64;
        for request in wire.requests {
            if !valid_custom_id(&request.custom_id) || !custom_ids.insert(request.custom_id.clone())
            {
                return Err(bad_request(
                    "invalid or duplicate Anthropic batch custom_id",
                ));
            }
            let estimate = estimate_request(&request.params)?;
            let cost_usd = estimate
                .cost_usd(catalog, now)
                .filter(|cost| cost.is_finite() && *cost >= 0.0)
                .ok_or_else(|| {
                    bad_request("Anthropic batch model has no applicable batch price")
                })?;
            estimated_tokens = estimated_tokens
                .checked_add(estimate.usage.total_tokens)
                .ok_or_else(|| bad_request("Anthropic batch estimated token count overflow"))?;
            models.insert(estimate.model);
            items.push(BatchReservationItem {
                custom_id: request.custom_id,
                cost_usd,
            });
        }
        Ok(Self {
            models,
            items,
            estimated_tokens,
        })
    }
}

fn estimate_request(params: &Value) -> Result<BatchItemUsage, GatewayError> {
    validate_billable_features(params)?;
    let model = params
        .get("model")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| bad_request("Anthropic batch item requires a model"))?;
    let max_tokens = params
        .get("max_tokens")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0 && i64::try_from(*value).is_ok())
        .ok_or_else(|| bad_request("Anthropic batch item requires a positive max_tokens"));
    let output_tokens = max_tokens?;
    let searches = estimated_searches(params)?;

    // The provider does admission and tokenization asynchronously. Serialized
    // UTF-8 bytes conservatively estimate text, tool schema and framing tokens.
    // Charge input at the highest cache-write tier for the reservation.
    let json_len = serde_json::to_vec(params)
        .map_err(|_| bad_request("cannot estimate Anthropic batch item size"))?
        .len();
    let input = u64::try_from(json_len)
        .ok()
        .and_then(|size| {
            SEARCH_INPUT_ESTIMATE
                .checked_mul(searches)?
                .checked_add(size)
        })
        .ok_or_else(|| bad_request("Anthropic batch input estimate overflow"))?;
    let total_tokens = input
        .checked_add(output_tokens)
        .filter(|value| i64::try_from(*value).is_ok())
        .ok_or_else(|| bad_request("Anthropic batch token estimate overflow"))?;
    Ok(BatchItemUsage {
        model: model.to_owned(),
        usage: NormalizedUsage {
            cache_write_tokens: input,
            cache_write_1h_tokens: input,
            output_tokens,
            total_tokens,
            web_search_requests: searches,
            ..Default::default()
        },
    })
}

fn validate_billable_features(params: &Value) -> Result<(), GatewayError> {
    for (field, supported) in [
        ("speed", "standard"),
        ("inference_geo", "global"),
        ("service_tier", "standard_only"),
    ] {
        if params
            .get(field)
            .is_some_and(|value| !value.is_null() && value.as_str() != Some(supported))
        {
            return Err(bad_request("unpriced Anthropic batch service option"));
        }
    }
    if ["container", "mcp_servers", "fallbacks"]
        .iter()
        .any(|field| params.get(field).is_some_and(|value| !value.is_null()))
    {
        return Err(bad_request("unsupported Anthropic batch execution option"));
    }
    let messages = params
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| bad_request("Anthropic batch item requires messages"))?;
    for message in messages {
        let body = message
            .get("content")
            .ok_or_else(|| bad_request("Anthropic batch message requires content"))?;
        validate_content(body)?;
    }
    Ok(())
}

fn validate_content(content: &Value) -> Result<(), GatewayError> {
    const TYPES: &[&str] = &[
        "text",
        "tool_use",
        "tool_result",
        "thinking",
        "redacted_thinking",
        "server_tool_use",
        "web_search_tool_result",
    ];
    if content.is_string() {
        return Ok(());
    }
    let blocks = content
        .as_array()
        .ok_or_else(|| bad_request("invalid Anthropic batch content"))?;
    for block in blocks {
        let kind = block
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !TYPES.contains(&kind) {
            return Err(bad_request("unsupported Anthropic batch content type"));
        }
        if kind == "tool_result"
            && let Some(nested) = block.get("content")
        {
            let plain = nested.is_string()
                || nested.as_array().is_some_and(|blocks| {
                    blocks
                        .iter()
                        .all(|item| item.get("type").and_then(Value::as_str) == Some("text"))
                });
            if !plain {
                return Err(bad_request(
                    "Anthropic batch tool results must contain text",
                ));
            }
        }
    }
    Ok(())
}

fn estimated_searches(params: &Value) -> Result<u64, GatewayError> {
    let Some(tools) = params.get("tools") else {
        return Ok(0);
    };
    let tools = tools
        .as_array()
        .ok_or_else(|| bad_request("invalid Anthropic batch tools"))?;
    tools.iter().try_fold(0_u64, |total, tool| {
        match tool.get("type").and_then(Value::as_str) {
            None | Some("custom") => Ok(total),
            Some("web_search_20250305" | "web_search_20260209") => {
                let max_uses = tool
                    .get("max_uses")
                    .and_then(Value::as_u64)
                    .filter(|value| *value > 0)
                    .ok_or_else(|| bad_request("Anthropic batch web search requires max_uses"))?;
                total
                    .checked_add(max_uses)
                    .ok_or_else(|| bad_request("Anthropic batch web-search cap overflow"))
            }
            Some(_) => Err(bad_request("unsupported Anthropic batch server tool")),
        }
    })
}

fn bad_request(message: &str) -> GatewayError {
    GatewayError::BadRequest(message.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    #[test]
    fn reserves_scout_web_search_and_all_nested_models() -> Result<(), Box<dyn std::error::Error>> {
        let catalog = ModelCatalog::from_file(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json"),
        )?;
        let request = |id, model, tools| {
            json!({
                "custom_id": id,
                "params": {"model":model, "max_tokens":1024, "messages":[{"role":"user","content":"Example"}], "tools": tools}
            })
        };
        let no_tools = request("plain", "claude-haiku-4-5", json!([]));
        let with_tools = request(
            "search",
            "claude-sonnet-4-6",
            json!([{
                "type":"web_search_20260209","name":"web_search","max_uses":2
            }]),
        );
        let body = serde_json::to_vec(&json!({"requests":[no_tools, with_tools]}))?;
        let admission = BatchAdmission::from_body(&body, &catalog, Utc::now())?;
        assert_eq!(
            admission.models,
            HashSet::from([
                "claude-haiku-4-5".to_owned(),
                "claude-sonnet-4-6".to_owned()
            ])
        );
        assert!(admission.estimated_tokens > 2 * SEARCH_INPUT_ESTIMATE);
        assert!(admission.items[1].cost_usd > admission.items[0].cost_usd + 0.02);
        Ok(())
    }

    #[test]
    fn rejects_unbounded_provider_tool_fees() {
        let item = json!({
            "model":"claude-sonnet-4-6", "max_tokens":1024, "messages":[{"role":"user","content":"Example"}],
            "tools":[{"type":"web_search_20260209","name":"web_search"}],
        });
        assert!(matches!(
            estimate_request(&item),
            Err(GatewayError::BadRequest(_))
        ));
    }
}
