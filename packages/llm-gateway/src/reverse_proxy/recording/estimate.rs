//! What a turn may have used whose provider never said so. Budgets count its price, and
//! spend never does.

use super::super::operation::Operation;
use crate::catalog::ModelCatalog;
use crate::types::NormalizedUsage;
use chrono::{DateTime, Utc};
use serde_json::Value;

/// Assumed for an answer that nobody saw, unless the request allows less.
const OUTPUT_TOKENS: u64 = 4096;
const BYTES_PER_TOKEN: usize = 4;
/// An image or a file in the request. Its encoded text says nothing about its tokens.
const MEDIA_TOKENS: usize = 1600;
/// Shorter texts are counted as they are.
const MEDIA_BYTES: usize = 1024;

/// The use of a text model, or `None` if the operation is not priced by text.
///
/// `seen_output` is what a stream had sent when it ended. Closing a stream stops the provider, so
/// nothing is assumed beyond it. A model reads at most its `context_window`. That limits one text, and
/// an embeddings request can carry many.
pub(in super::super) fn estimated_usage(
    operation: Operation,
    request: &Value,
    seen_output: u64,
    context_window: Option<u64>,
) -> Option<NormalizedUsage> {
    let (output_tokens, most_input) = match operation {
        Operation::ChatCompletions
        | Operation::Responses
        | Operation::Messages
        | Operation::GenerateContent => {
            let output = if seen_output > 0 {
                seen_output
            } else {
                OUTPUT_TOKENS.min(output_limit(request).unwrap_or(OUTPUT_TOKENS))
            };
            (output, context_window.unwrap_or(u64::MAX))
        }
        Operation::Embeddings | Operation::Decisions => (0, u64::MAX),
        _ => return None,
    };
    let input_tokens = text_bytes(request).div_ceil(BYTES_PER_TOKEN);
    Some(NormalizedUsage {
        input_tokens: u64::try_from(input_tokens)
            .unwrap_or(u64::MAX)
            .min(most_input),
        output_tokens,
        service_tier: request
            .get("service_tier")
            .and_then(Value::as_str)
            .map(str::to_owned),
        ..NormalizedUsage::default()
    })
}

/// The use of a Realtime response: that of the one before, which read almost the same session.
pub(in super::super) fn estimated_response(previous: Option<&NormalizedUsage>) -> NormalizedUsage {
    previous.cloned().unwrap_or_else(|| NormalizedUsage {
        output_tokens: OUTPUT_TOKENS,
        ..NormalizedUsage::default()
    })
}

/// The price of `usage` by the first of `models` that has one.
pub(in super::super) fn estimated_cost_usd(
    catalog: &ModelCatalog,
    models: [&str; 2],
    usage: &NormalizedUsage,
    at: DateTime<Utc>,
) -> Option<f64> {
    models
        .into_iter()
        .find_map(|model| catalog.price_usage(model, usage, at))
        .map(|price| price.usd)
}

fn output_limit(request: &Value) -> Option<u64> {
    [
        "/max_completion_tokens",
        "/max_output_tokens",
        "/max_tokens",
        "/generationConfig/maxOutputTokens",
        "/generation_config/max_output_tokens",
    ]
    .into_iter()
    .find_map(|path| request.pointer(path)?.as_u64())
}

fn text_bytes(value: &Value) -> usize {
    match value {
        Value::String(text) if is_media(text) => MEDIA_TOKENS * BYTES_PER_TOKEN,
        Value::String(text) => text.len(),
        Value::Array(items) => items.iter().map(text_bytes).sum(),
        Value::Object(fields) => fields
            .iter()
            .map(|(name, value)| name.len() + text_bytes(value))
            .sum(),
        Value::Null | Value::Bool(_) | Value::Number(_) => BYTES_PER_TOKEN,
    }
}

/// Whether `text` is encoded data: a data URL, or Base64 without one.
fn is_media(text: &str) -> bool {
    let is_base64 = |byte: &u8| byte.is_ascii_alphanumeric() || b"+/-_=".contains(byte);
    text.len() >= MEDIA_BYTES
        && (text.starts_with("data:") || text.as_bytes().iter().take(MEDIA_BYTES).all(is_base64))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tokens(operation: Operation, request: &Value, seen: u64) -> Option<(u64, u64)> {
        estimated_usage(operation, request, seen, Some(1700))
            .map(|u| (u.input_tokens, u.output_tokens))
    }

    #[test]
    fn output_is_what_was_seen_or_what_the_request_allows() {
        let chat = Operation::ChatCompletions;
        let output = |request: Value, seen| tokens(chat, &request, seen).map(|(_, output)| output);
        assert_eq!(output(json!({}), 0), Some(4096));
        assert_eq!(output(json!({"max_tokens": 64_000}), 0), Some(4096));
        assert_eq!(output(json!({"max_completion_tokens": 100}), 0), Some(100));
        assert_eq!(output(json!({"max_tokens": 100}), 7), Some(7));
        let gemini = json!({"generationConfig": {"maxOutputTokens": 50}});
        assert_eq!(output(gemini, 0), Some(50));
    }

    #[test]
    fn input_counts_text_and_not_the_length_of_encoded_media() {
        let text = |content: String| json!({"input": content});
        let embed = |request: &Value| tokens(Operation::Embeddings, request, 0);
        assert_eq!(embed(&text("a b".repeat(1001))), Some((752, 0)));
        for image in ["data:image/png;base64,", ""] {
            let request = text(format!("{image}{}", "iVBO".repeat(1_000_000)));
            assert_eq!(embed(&request), Some((1602, 0)));
        }
    }

    #[test]
    fn a_model_reads_at_most_its_context_window() {
        let request = json!({"input": "a b".repeat(4000), "max_output_tokens": 5});
        assert_eq!(tokens(Operation::Responses, &request, 0), Some((1700, 5)));
        let many = json!({"input": vec!["a b".repeat(1000); 4]});
        assert_eq!(tokens(Operation::Embeddings, &many, 0), Some((3002, 0)));
    }

    #[test]
    fn what_is_not_priced_by_text_has_no_estimate() {
        for operation in [
            Operation::Images,
            Operation::Transcriptions,
            Operation::Files,
        ] {
            assert_eq!(tokens(operation, &json!({"prompt": "a"}), 0), None);
        }
    }
}
