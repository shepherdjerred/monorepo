//! Grok Build traffic to `api2.cursor.sh`.
//!
//! The payloads are Protocol Buffers without a published schema, so nothing is read from them. A
//! streaming call is recorded as one turn of an unknown model without a price, which keeps the
//! traffic visible in the unpriced counts.

use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, build_subscription_turn, header_ci,
    strip_query,
};
use crate::types::{NormalizedUsage, Provider};
use serde_json::Value;

pub const HOST: &str = "api2.cursor.sh";
const SOURCE_CLI: &str = "grok-build";

/// Connect gives streaming calls a content type of their own. gRPC does not, so all of its calls
/// count. Unary Connect calls are account and telemetry traffic, not generated output.
fn is_streaming_call(exchange: &HttpExchange<'_>) -> bool {
    let content_type = header_ci(exchange.request_headers, "content-type")
        .unwrap_or_default()
        .to_ascii_lowercase();
    exchange.method.eq_ignore_ascii_case("POST")
        && ["application/connect+", "application/grpc"]
            .iter()
            .any(|streaming| content_type.starts_with(streaming))
}

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    if !is_streaming_call(exchange) {
        return ParsedExchange::default();
    }
    let turn = build_subscription_turn(SubscriptionTurnInput {
        provider: Provider::Xai,
        caller_name: SOURCE_CLI,
        caller_host: exchange.caller_host,
        session_id: None,
        model: "unknown".to_owned(),
        response_model: None,
        operation: "connect.stream",
        endpoint: strip_query(exchange.path),
        status_code: exchange.status_code,
        usage: NormalizedUsage::default(),
        request_headers: exchange.request_headers,
        response_headers: exchange.response_headers,
        request_body: Value::Null,
        response_body: Value::Null,
        started_at: exchange.started_at,
        ended_at: exchange.ended_at,
    });
    ParsedExchange {
        turn: Some(turn),
        ..ParsedExchange::default()
    }
}
