//! Decode Anthropic's unordered JSONL batch results without retaining message bodies.

use crate::catalog::ModelCatalog;
use crate::types::{NormalizedUsage, Provider};
use chrono::{DateTime, Utc};
use serde::Deserialize;

#[derive(Debug, PartialEq)]
pub struct BatchItemResult {
    pub custom_id: String,
    pub outcome: BatchItemOutcome,
}

#[derive(Debug, PartialEq)]
pub enum BatchItemOutcome {
    Succeeded(BatchItemUsage),
    Errored,
    Canceled,
    Expired,
}

impl BatchItemOutcome {
    pub(crate) const fn as_str(&self) -> &'static str {
        match self {
            Self::Succeeded(_) => "succeeded",
            Self::Errored => "errored",
            Self::Canceled => "canceled",
            Self::Expired => "expired",
        }
    }
}

#[derive(Debug, PartialEq)]
pub struct BatchItemUsage {
    pub model: String,
    pub usage: NormalizedUsage,
}

impl BatchItemUsage {
    /// The batch tier discounts tokens, including cache tokens. Web search has
    /// a separate per-use charge at its standard price.
    #[must_use]
    pub fn cost_usd(&self, catalog: &ModelCatalog, at: DateTime<Utc>) -> Option<f64> {
        let entry = catalog.get(&self.model)?;
        if entry.provider != Provider::Anthropic {
            return None;
        }

        let token_usage = NormalizedUsage {
            web_search_requests: 0,
            service_tier: Some("batch".to_owned()),
            ..self.usage.clone()
        };
        // A batch is refused rather than reserved at a rate it will not be billed.
        if catalog.lacks_tier_rate(&self.model, &token_usage, at) {
            return None;
        }
        let tool_usage = NormalizedUsage {
            web_search_requests: self.usage.web_search_requests,
            ..Default::default()
        };
        let token_cost = catalog.compute_cost_usd(&self.model, &token_usage, at)?;
        let tool_cost = catalog.compute_cost_usd(&self.model, &tool_usage, at)?;
        Some(token_cost + tool_cost)
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum BatchDecodeError {
    #[error("Anthropic batch result line {line} exceeds {max_bytes} bytes")]
    LineTooLong { line: usize, max_bytes: usize },
    #[error("invalid Anthropic batch result at line {line}")]
    InvalidResult { line: usize },
}

/// Holds at most one result line. The caller retains the remaining bytes in
/// each HTTP chunk and can await settlement of each item before decoding more.
pub struct BatchResultsDecoder {
    line: Vec<u8>,
    line_number: usize,
    max_line_bytes: usize,
}

impl BatchResultsDecoder {
    #[must_use]
    pub fn new(max_line_bytes: usize) -> Self {
        Self {
            line: Vec::new(),
            line_number: 1,
            max_line_bytes,
        }
    }

    /// Consume through the first delimiter in the chunk, or buffer a partial
    /// line when the chunk ends before a delimiter arrives.
    pub fn read(&mut self, chunk: &mut &[u8]) -> Result<Option<BatchItemResult>, BatchDecodeError> {
        let Some(end) = chunk.iter().position(|&byte| byte == b'\n') else {
            self.extend(chunk)?;
            *chunk = &[];
            return Ok(None);
        };
        self.extend(&chunk[..end])?;
        *chunk = &chunk[end + 1..];
        self.take_line().map(Some)
    }

    /// Decode an unterminated final line after a successful upstream EOF.
    pub fn finish(mut self) -> Result<Option<BatchItemResult>, BatchDecodeError> {
        if self.line.is_empty() {
            return Ok(None);
        }
        self.take_line().map(Some)
    }

    fn extend(&mut self, bytes: &[u8]) -> Result<(), BatchDecodeError> {
        if bytes.len() > self.max_line_bytes.saturating_sub(self.line.len()) {
            return Err(BatchDecodeError::LineTooLong {
                line: self.line_number,
                max_bytes: self.max_line_bytes,
            });
        }
        self.line.extend_from_slice(bytes);
        Ok(())
    }

    fn take_line(&mut self) -> Result<BatchItemResult, BatchDecodeError> {
        let line_number = self.line_number;
        self.line_number += 1;
        let result = serde_json::from_slice::<ResultWire>(&self.line)
            .ok()
            .and_then(ResultWire::normalize)
            .ok_or(BatchDecodeError::InvalidResult { line: line_number });
        self.line.clear();
        result
    }
}

#[derive(Deserialize)]
struct ResultWire {
    custom_id: String,
    result: OutcomeWire,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OutcomeWire {
    Succeeded { message: MessageWire },
    Errored,
    Canceled,
    Expired,
}

#[derive(Deserialize)]
struct MessageWire {
    model: String,
    usage: UsageWire,
}

#[derive(Deserialize)]
struct UsageWire {
    input_tokens: u64,
    output_tokens: u64,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation: Option<CacheCreationWire>,
    output_tokens_details: Option<OutputDetailsWire>,
    server_tool_use: Option<ServerToolUseWire>,
}

#[derive(Default, Deserialize)]
struct CacheCreationWire {
    ephemeral_5m_input_tokens: Option<u64>,
    ephemeral_1h_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct OutputDetailsWire {
    thinking_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct ServerToolUseWire {
    web_search_requests: Option<u64>,
}

impl ResultWire {
    fn normalize(self) -> Option<BatchItemResult> {
        let id = self.custom_id;
        if !valid_custom_id(&id) {
            return None;
        }
        let outcome = match self.result {
            OutcomeWire::Succeeded { message } => {
                if message.model.is_empty() {
                    return None;
                }
                BatchItemOutcome::Succeeded(BatchItemUsage {
                    model: message.model,
                    usage: message.usage.normalize()?,
                })
            }
            OutcomeWire::Errored => BatchItemOutcome::Errored,
            OutcomeWire::Canceled => BatchItemOutcome::Canceled,
            OutcomeWire::Expired => BatchItemOutcome::Expired,
        };
        Some(BatchItemResult {
            custom_id: id,
            outcome,
        })
    }
}

pub(crate) fn valid_custom_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

impl UsageWire {
    fn normalize(self) -> Option<NormalizedUsage> {
        let cache = self.cache_creation.unwrap_or_default();
        let cache_write_5m = cache.ephemeral_5m_input_tokens.unwrap_or_default();
        let cache_write_1h = cache.ephemeral_1h_input_tokens.unwrap_or_default();
        let cache_write_split = cache_write_5m.checked_add(cache_write_1h)?;
        let cache_write = self
            .cache_creation_input_tokens
            .unwrap_or(cache_write_split);
        if cache_write_split > 0 && cache_write_split != cache_write {
            return None;
        }
        let cache_read = self.cache_read_input_tokens.unwrap_or_default();
        let total = self
            .input_tokens
            .checked_add(cache_read)?
            .checked_add(cache_write)?
            .checked_add(self.output_tokens)?;
        let thinking = self
            .output_tokens_details
            .and_then(|d| d.thinking_tokens)
            .unwrap_or_default();
        let web_search = self
            .server_tool_use
            .and_then(|u| u.web_search_requests)
            .unwrap_or_default();
        if i64::try_from(total).is_err()
            || thinking > self.output_tokens
            || i64::try_from(web_search).is_err()
        {
            return None;
        }
        Some(NormalizedUsage {
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            cache_read_tokens: cache_read,
            cache_write_tokens: cache_write,
            cache_write_5m_tokens: cache_write_5m,
            cache_write_1h_tokens: cache_write_1h,
            reasoning_tokens: thinking,
            total_tokens: total,
            service_tier: Some("batch".to_owned()),
            web_search_requests: web_search,
            ..Default::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    const SUCCESS: &str = r#"{"custom_id":"result-2","result":{"type":"succeeded","message":{"model":"claude-haiku-4-5-20251001","content":[{"type":"text","text":"résultat"}],"usage":{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":20,"cache_creation_input_tokens":300,"cache_creation":{"ephemeral_5m_input_tokens":100,"ephemeral_1h_input_tokens":200},"output_tokens_details":{"thinking_tokens":5},"server_tool_use":{"web_search_requests":2}}}}}"#;

    #[test]
    fn a_model_without_a_batch_rate_has_no_batch_price() -> Result<(), crate::types::GatewayError> {
        let priced = |multipliers: serde_json::Value| {
            let raw = serde_json::json!({"m": {"id": "m", "provider": "anthropic",
                "displayName": "M", "status": "current", "pricing": {"modality": "text",
                    "input": 1.0, "output": 2.0, "serviceTierMultipliers": multipliers}}});
            let item = BatchItemUsage {
                model: "m".to_owned(),
                usage: NormalizedUsage {
                    input_tokens: 1_000_000,
                    ..NormalizedUsage::default()
                },
            };
            ModelCatalog::from_json_str(&raw.to_string())
                .map(|catalog| item.cost_usd(&catalog, Utc::now()))
        };
        assert_eq!(priced(serde_json::json!({"batch": 0.5}))?, Some(0.5));
        assert_eq!(priced(serde_json::json!({"priority": 2.0}))?, None);
        Ok(())
    }

    #[test]
    fn streams_fragmented_results_with_one_item_per_call() -> Result<(), BatchDecodeError> {
        let data = format!(
            "{SUCCESS}\r\n{}\n{}",
            r#"{"custom_id":"result-1","result":{"type":"expired"}}"#,
            r#"{"custom_id":"result-0","result":{"type":"canceled"}}"#
        );
        let mut decoder = BatchResultsDecoder::new(1024);
        let mut items = Vec::new();
        for byte in data.as_bytes().chunks(1) {
            let mut chunk = byte;
            if let Some(item) = decoder.read(&mut chunk)? {
                items.push(item);
            }
            assert!(chunk.is_empty());
        }
        items.extend(decoder.finish()?);
        assert_eq!(
            items
                .iter()
                .map(|item| item.custom_id.as_str())
                .collect::<Vec<_>>(),
            ["result-2", "result-1", "result-0"]
        );
        assert_eq!(items[1].outcome, BatchItemOutcome::Expired);
        assert_eq!(items[2].outcome, BatchItemOutcome::Canceled);
        if let BatchItemOutcome::Succeeded(ref billed) = items[0].outcome {
            assert_eq!(billed.model, "claude-haiku-4-5-20251001");
            assert_eq!(
                billed.usage.total_tokens,
                [100, 50, 20, 100, 200].into_iter().sum::<u64>()
            );
            assert_eq!(billed.usage.reasoning_tokens, 5);
            assert_eq!(billed.usage.web_search_requests, 2);
        } else {
            assert!(matches!(items[0].outcome, BatchItemOutcome::Succeeded(_)));
        }
        Ok(())
    }

    #[test]
    fn charges_actual_models_for_tokens_and_charges_web_search_per_use()
    -> Result<(), Box<dyn std::error::Error>> {
        let catalog_path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
        let catalog = ModelCatalog::from_file(&catalog_path)?;
        let data = format!(
            "{SUCCESS}\n{}\n",
            SUCCESS.replace("claude-haiku-4-5-20251001", "claude-sonnet-4-6")
        );
        let mut chunk = data.as_bytes();
        let mut decoder = BatchResultsDecoder::new(1024);
        let when = DateTime::parse_from_rfc3339("2026-07-01T00:00:00Z")?.with_timezone(&Utc);

        for (model, token_prices) in [
            ("claude-haiku-4-5-20251001", [1.0, 5.0, 0.1, 1.25, 2.0]),
            ("claude-sonnet-4-6", [3.0, 15.0, 0.3, 3.75, 6.0]),
        ] {
            let Some(BatchItemResult {
                outcome: BatchItemOutcome::Succeeded(billed),
                ..
            }) = decoder.read(&mut chunk)?
            else {
                return Err(std::io::Error::other("expected a successful batch item").into());
            };
            assert_eq!(billed.model, model);
            let total_token_cost = [100., 50., 20., 100., 200.]
                .into_iter()
                .zip(token_prices)
                .map(|(count, price)| count * price)
                .sum::<f64>();
            let expected = total_token_cost * 0.5 / 1_000_000.0 + 2.0 * 0.01;
            let priced = billed
                .cost_usd(&catalog, when)
                .ok_or_else(|| std::io::Error::other("missing model price"))?;
            assert!((priced - expected).abs() < 1e-12);
        }
        assert!(chunk.is_empty());
        assert!(decoder.finish()?.is_none());
        Ok(())
    }

    #[test]
    fn rejects_a_line_larger_than_the_limit_across_chunks() -> Result<(), BatchDecodeError> {
        let mut decoder = BatchResultsDecoder::new(4);
        assert!(decoder.read(&mut b"123".as_slice())?.is_none());
        assert_eq!(
            decoder.read(&mut b"45\n".as_slice()),
            Err(BatchDecodeError::LineTooLong {
                line: 1,
                max_bytes: 4
            })
        );
        Ok(())
    }

    #[test]
    fn refuses_to_treat_malformed_usage_as_an_unbilled_result() {
        let mut decoder = BatchResultsDecoder::new(512);
        let line = b"{\"custom_id\":\"broken\",\"result\":{\"type\":\"succeeded\",\"message\":{\"model\":\"claude-haiku-4-5\",\"usage\":{\"input_tokens\":10}}}}\n";
        assert_eq!(
            decoder.read(&mut line.as_slice()),
            Err(BatchDecodeError::InvalidResult { line: 1 })
        );
    }
}
