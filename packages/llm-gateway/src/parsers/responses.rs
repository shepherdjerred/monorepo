use crate::parsers::{
    HttpExchange, SubscriptionTurnInput, build_subscription_turn, is_sse_response,
    parse_json_or_null, parse_sse_json_events, sse_events_to_json_array,
};
use crate::types::{CapturedTurn, NormalizedUsage, Provider};
use serde_json::Value;

pub(crate) struct ResponsesHttpSpec<'a> {
    pub(crate) provider: Provider,
    pub(crate) source_cli: &'static str,
    pub(crate) endpoint: &'a str,
    pub(crate) session_id: Option<String>,
    pub(crate) include_incomplete_and_failed: bool,
}

/// Parse an OpenAI-compatible `/responses` HTTP exchange (JSON or SSE) into a [`CapturedTurn`].
pub(crate) fn parse_responses_http<U, E>(
    exchange: &HttpExchange<'_>,
    spec: ResponsesHttpSpec<'_>,
    mut extract_usage: U,
    mut on_sse_event: E,
) -> CapturedTurn
where
    U: FnMut(&Value, &Value) -> NormalizedUsage,
    E: FnMut(Option<&str>, &Value),
{
    let req_json = parse_json_or_null(exchange.request_body);
    let req_model = req_json
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_owned);

    let resp_bytes = exchange.response_body;
    let mut response_model: Option<String> = None;
    let mut usage = NormalizedUsage::default();

    let resp_json = if is_sse_response(exchange.response_headers, resp_bytes) {
        let events = parse_sse_json_events(resp_bytes);
        for (ev_name, payload) in &events {
            let kind = payload
                .get("type")
                .and_then(Value::as_str)
                .or(ev_name.as_deref());
            let is_terminal = matches!(kind, Some("response.completed" | "response.done"))
                || (spec.include_incomplete_and_failed
                    && matches!(kind, Some("response.incomplete" | "response.failed")));
            if is_terminal {
                if let Some(resp) = payload.get("response") {
                    if let Some(m) = resp.get("model").and_then(Value::as_str) {
                        response_model = Some(m.to_owned());
                    }
                    if let Some(u) = resp.get("usage") {
                        usage = extract_usage(u, resp);
                    }
                }
            } else {
                on_sse_event(kind, payload);
            }
        }
        sse_events_to_json_array(events)
    } else {
        let json = parse_json_or_null(resp_bytes);
        if let Some(m) = json.get("model").and_then(Value::as_str) {
            response_model = Some(m.to_owned());
        }
        if let Some(u) = json.get("usage") {
            usage = extract_usage(u, &json);
        }
        json
    };

    let model = req_model
        .or_else(|| response_model.clone())
        .unwrap_or_else(|| "unknown".to_owned());

    build_subscription_turn(SubscriptionTurnInput {
        provider: spec.provider,
        caller_name: spec.source_cli,
        caller_host: exchange.caller_host,
        session_id: spec.session_id,
        model,
        response_model,
        operation: "responses",
        endpoint: spec.endpoint,
        status_code: exchange.status_code,
        usage,
        request_headers: exchange.request_headers,
        response_headers: exchange.response_headers,
        request_body: req_json,
        response_body: resp_json,
        started_at: exchange.started_at,
        ended_at: exchange.ended_at,
    })
}
