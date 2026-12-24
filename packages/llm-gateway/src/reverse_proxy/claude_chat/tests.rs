use super::super::FALLBACK_HEADER;
use super::super::test_support::Gateway;
use super::*;
use crate::types::CostBasis;
use axum::Router;
use axum::http::HeaderMap;
use axum::routing::post;
use serde_json::json;
use std::sync::{Arc, Mutex};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const HAIKU: &str = "claude-haiku-4-5";

fn translate(request: Value) -> Result<Value, GatewayError> {
    translate_request(request, None).map(|request| request.body)
}

#[test]
fn a_tool_conversation_becomes_a_messages_request() -> TestResult {
    let body = translate(json!({
        "model": HAIKU,
        "max_completion_tokens": 100,
        "temperature": 0.5,
        "stop": "END",
        "user": "u1",
        "service_tier": "default",
        "reasoning_effort": "low",
        "parallel_tool_calls": false,
        "tool_choice": "required",
        "n": 1, "store": false, "logprobs": null, "presence_penalty": 0.0,
        "response_format": {"type": "json_schema", "json_schema": {
            "name": "out", "strict": true, "schema": {"type": "object"}
        }},
        "tools": [
            {"type": "function", "function": {
                "name": "look", "description": "Look", "strict": true,
                "parameters": {"type": "object", "properties": {"at": {"type": "string"}}}
            }},
            {"type": "function", "function": {"name": "wait"}}
        ],
        "messages": [
            {"role": "system", "content": "Be brief."},
            {"role": "developer", "content": [{"type": "text", "text": "Use tools."}]},
            {"role": "user", "content": [
                {"type": "text", "text": "What are these?"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}},
                {"type": "image_url", "image_url": {"url": "https://example.com/a.png", "detail": "auto"}}
            ]},
            {"role": "assistant", "content": "", "refusal": null, "annotations": [], "tool_calls": [
                {"id": "t1", "type": "function", "function": {"name": "look", "arguments": "{\"at\":\"a\"}"}},
                {"id": "t2", "type": "function", "function": {"name": "wait", "arguments": ""}}
            ]},
            {"role": "tool", "tool_call_id": "t1", "content": "a cat"},
            {"role": "tool", "tool_call_id": "t2", "content": [{"type": "text", "text": "done"}]},
            {"role": "user", "content": "And now?"},
            {"role": "system", "content": "Answer in French."}
        ]
    }))?;
    assert_eq!(
        body,
        json!({
            "model": HAIKU,
            "max_tokens": 100,
            "temperature": 0.5,
            "stop_sequences": ["END"],
            "metadata": {"user_id": "u1"},
            "service_tier": "standard_only",
            "output_config": {
                "effort": "low",
                "format": {"type": "json_schema", "schema": {"type": "object"}}
            },
            "tool_choice": {"type": "any", "disable_parallel_tool_use": true},
            "cache_control": {"type": "ephemeral"},
            "tools": [
                {"name": "look", "description": "Look", "strict": true,
                 "input_schema": {"type": "object", "properties": {"at": {"type": "string"}}}},
                {"name": "wait", "input_schema": {"type": "object", "properties": {}}}
            ],
            "system": [
                {"type": "text", "text": "Be brief."},
                {"type": "text", "text": "Use tools."}
            ],
            "messages": [
                {"role": "user", "content": [
                    {"type": "text", "text": "What are these?"},
                    {"type": "image", "source": {
                        "type": "base64", "media_type": "image/png", "data": "AAAA"
                    }},
                    {"type": "image", "source": {"type": "url", "url": "https://example.com/a.png"}}
                ]},
                {"role": "assistant", "content": [
                    {"type": "tool_use", "id": "t1", "name": "look", "input": {"at": "a"}},
                    {"type": "tool_use", "id": "t2", "name": "wait", "input": {}}
                ]},
                {"role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "t1",
                     "content": [{"type": "text", "text": "a cat"}]},
                    {"type": "tool_result", "tool_use_id": "t2",
                     "content": [{"type": "text", "text": "done"}]}
                ]},
                {"role": "user", "content": [{"type": "text", "text": "And now?"}]},
                {"role": "system", "content": [{"type": "text", "text": "Answer in French."}]}
            ]
        })
    );
    Ok(())
}

fn hello(extra: &Value) -> Value {
    let mut request = json!({"model": HAIKU, "messages": [{"role": "user", "content": "hi"}]});
    if let (Some(request), Some(extra)) = (request.as_object_mut(), extra.as_object()) {
        request.extend(extra.clone());
    }
    request
}

#[test]
fn callers_choose_what_to_cache_and_single_questions_are_not_cached() -> TestResult {
    let body = translate(hello(&json!({})))?;
    assert!(body.get("cache_control").is_none());
    assert_eq!(body["max_tokens"], 64_000);

    let mark = json!({"type": "ephemeral", "ttl": "1h"});
    let body = translate(hello(&json!({"cache_control": mark})))?;
    assert_eq!(body["cache_control"], mark);
    let body = translate(hello(&json!({"messages": [
        {"role": "system", "content": [{"type": "text", "text": "Long", "cache_control": mark}]},
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "hello"},
        {"role": "user", "content": "bye"}
    ]})))?;
    assert_eq!(body["system"][0]["cache_control"], mark);
    assert!(body.get("cache_control").is_none(), "the caller chose");
    Ok(())
}

#[test]
fn whatever_cannot_be_translated_is_refused_by_name() {
    let message = |message: Value| json!({"messages": [message]});
    let user_part = |part: Value| message(json!({"role": "user", "content": [part]}));
    let call = |arguments: &str| {
        message(json!({"role": "assistant", "tool_calls": [{
            "id": "t1", "type": "function", "function": {"name": "f", "arguments": arguments}
        }]}))
    };
    for (extra, named) in [
        (json!({"n": 2}), "'n'"),
        (json!({"seed": 7}), "'seed'"),
        (json!({"logprobs": true}), "'logprobs'"),
        (json!({"store": true}), "'store'"),
        (json!({"verbosity": "low"}), "'verbosity'"),
        (json!({"prompt_cache_key": "k"}), "'prompt_cache_key'"),
        (json!({"frequency_penalty": 0.5}), "'frequency_penalty'"),
        (json!({"modalities": ["text", "audio"]}), "'modalities'"),
        (json!({"web_search_options": {}}), "'web_search_options'"),
        (json!({"functions": []}), "'functions'"),
        (json!({"invented": 1}), "'invented'"),
        (json!({"temperature": 1.5}), "'temperature'"),
        (json!({"service_tier": "flex"}), "'service_tier'"),
        (json!({"reasoning_effort": "minimal"}), "'reasoning_effort'"),
        (
            json!({"max_tokens": 1, "max_completion_tokens": 2}),
            "'max_tokens'",
        ),
        (
            json!({"response_format": {"type": "json_object"}}),
            "'json_object'",
        ),
        (
            json!({"stream_options": {"include_obfuscation": true}}),
            "'include_obfuscation'",
        ),
        (json!({"tool_choice": "required"}), "'tools'"),
        (
            json!({"tools": [{"type": "custom", "custom": {"name": "x"}}]}),
            "'custom'",
        ),
        (
            json!({
                "tools": [{"type": "function", "function": {"name": "f"}}],
                "tool_choice": {"type": "allowed_tools", "allowed_tools": {}}
            }),
            "'allowed_tools'",
        ),
        (
            user_part(json!({"type": "input_audio", "input_audio": {}})),
            "'input_audio'",
        ),
        (
            user_part(
                json!({"type": "image_url", "image_url": {"url": "https://a", "detail": "low"}}),
            ),
            "'detail'",
        ),
        (
            message(json!({"role": "user", "content": "hi", "name": "Ann"})),
            "'name'",
        ),
        (
            message(json!({"role": "function", "content": "x"})),
            "'function'",
        ),
        (call("not json"), "'t1'"),
        (call("[1]"), "'t1'"),
    ] {
        let refused = translate(hello(&extra));
        assert!(
            matches!(&refused, Err(GatewayError::BadRequest(why)) if why.contains(named)),
            "{extra}: {refused:?}"
        );
    }
}

#[test]
fn stop_reasons_and_usage_map_to_openai() -> TestResult {
    for (reason, expected) in [
        ("end_turn", "stop"),
        ("stop_sequence", "stop"),
        ("tool_use", "tool_calls"),
        ("max_tokens", "length"),
        ("model_context_window_exceeded", "length"),
        ("schema_enforcement_failed", "length"),
        ("refusal", "content_filter"),
        ("something_new", "length"),
    ] {
        let answer = translate_response(
            &serde_json::to_vec(&json!({
                "id": "msg_1", "model": HAIKU, "stop_reason": reason,
                "content": [
                    {"type": "thinking", "thinking": "hm", "signature": "s"},
                    {"type": "tool_use", "id": "t1", "name": "f", "input": {"a": 1}}
                ],
                "usage": {
                    "input_tokens": 10, "cache_read_input_tokens": 200,
                    "cache_creation_input_tokens": 30, "output_tokens": 5
                }
            }))?,
            7,
        )?;
        let choice = &answer["choices"][0];
        assert_eq!(choice["finish_reason"], expected);
        assert_eq!(choice["message"]["content"], Value::Null);
        assert_eq!(
            choice["message"]["tool_calls"][0]["function"]["arguments"],
            r#"{"a":1}"#
        );
        assert_eq!(answer["usage"]["prompt_tokens"], 240);
        assert_eq!(answer["usage"]["total_tokens"], 245);
        assert_eq!(
            answer["usage"]["prompt_tokens_details"],
            json!({"cached_tokens": 200, "cache_write_tokens": 30})
        );
    }
    Ok(())
}

const EVENTS: &str = concat!(
    "event: message_start\n",
    r#"data: {"type":"message_start","message":{"id":"msg_1","model":"claude-haiku-4-5-20251001","usage":{"input_tokens":1000,"cache_read_input_tokens":4000,"cache_creation_input_tokens":0,"output_tokens":1}}}"#,
    "\n\nevent: ping\ndata: {\"type\":\"ping\"}\n\n",
    r#"data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
    "\n\n",
    r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Héllo"}}"#,
    "\r\n\r\n",
    r#"data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"look","input":{}}}"#,
    "\n\n",
    r#"data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":""}}"#,
    "\n\n",
    r#"data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"at\":1}"}}"#,
    "\n\n",
    "data: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
    r#"data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"t2","name":"wait","input":{}}}"#,
    "\n\n",
    "data: {\"type\":\"content_block_stop\",\"index\":2}\n\n",
    r#"data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":null,"output_tokens":50}}"#,
    "\n\n",
    "data: {\"type\":\"message_stop\"}\n\n",
);

fn chunks(stream: &[u8]) -> Result<Vec<Value>, Box<dyn std::error::Error>> {
    std::str::from_utf8(stream)?
        .split_terminator("\n\n")
        .map(|event| event.strip_prefix("data: ").ok_or("not a data event"))
        .filter(|data| *data != Ok("[DONE]"))
        .map(|data| Ok(serde_json::from_str(data?)?))
        .collect()
}

#[test]
fn a_stream_translates_the_same_however_it_is_split() -> TestResult {
    let mut whole = ChunkTranslator::new(true, 7);
    let expected = whole.push(EVENTS.as_bytes());
    let mut split = ChunkTranslator::new(true, 7);
    let pieces: Vec<u8> = EVENTS
        .as_bytes()
        .chunks(1)
        .flat_map(|byte| split.push(byte))
        .collect();
    assert_eq!(pieces, expected);
    assert!(expected.ends_with(b"data: [DONE]\n\n"));

    let chunks = chunks(&expected)?;
    let (last, body) = chunks.split_last().ok_or("no chunks")?;
    assert_eq!(last["choices"], json!([]));
    assert_eq!(last["usage"]["prompt_tokens"], 5000);
    assert_eq!(last["usage"]["completion_tokens"], 50);
    assert!(body.iter().all(|chunk| chunk["usage"].is_null()));
    let deltas: Vec<_> = body
        .iter()
        .map(|chunk| &chunk["choices"][0]["delta"])
        .collect();
    assert_eq!(
        json!(deltas),
        json!([
            {"role": "assistant", "content": ""},
            {"content": "Héllo"},
            {"tool_calls": [{"index": 0, "id": "t1", "type": "function",
                             "function": {"name": "look", "arguments": ""}}]},
            {"tool_calls": [{"index": 0, "function": {"arguments": "{\"at\":1}"}}]},
            {"tool_calls": [{"index": 1, "id": "t2", "type": "function",
                             "function": {"name": "wait", "arguments": ""}}]},
            {"tool_calls": [{"index": 1, "function": {"arguments": "{}"}}]},
            {}
        ])
    );
    let finish = body.last().ok_or("no finish")?;
    assert_eq!(finish["choices"][0]["finish_reason"], "tool_calls");
    Ok(())
}

#[test]
fn an_error_in_a_stream_reaches_the_client_and_ends_it() -> TestResult {
    let mut translator = ChunkTranslator::new(false, 7);
    let out = translator.push(
        concat!(
            "event: error\n",
            r#"data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
            "\n\ndata: {\"type\":\"message_stop\"}\n\n"
        )
        .as_bytes(),
    );
    let chunks = chunks(&out)?;
    assert_eq!(chunks.len(), 1);
    assert_eq!(chunks[0]["error"]["message"], "Overloaded");
    assert!(!out.ends_with(b"[DONE]\n\n"));
    Ok(())
}

type Seen = Arc<Mutex<Vec<(HeaderMap, Value)>>>;

/// Claude, streaming when asked to, overloaded when asked for `overload`.
fn claude() -> (Router, Seen) {
    let seen = Seen::default();
    let log = seen.clone();
    let answer = move |headers: HeaderMap, axum::Json(body): axum::Json<Value>| {
        if let Ok(mut log) = log.lock() {
            log.push((headers, body.clone()));
        }
        async move {
            if body["metadata"]["user_id"] == "overload" {
                let error = json!({"type": "error", "error": {
                    "type": "overloaded_error", "message": "Overloaded"
                }});
                return (529, "application/json", error.to_string());
            }
            if body["stream"] == true {
                return (200, "text/event-stream", EVENTS.to_owned());
            }
            let message = json!({
                "id": "msg_1", "type": "message", "role": "assistant",
                "model": "claude-haiku-4-5-20251001", "stop_reason": "end_turn",
                "content": [{"type": "text", "text": "Hello"}],
                "usage": {"input_tokens": 1000, "cache_read_input_tokens": 4000, "output_tokens": 50}
            });
            (200, "application/json", message.to_string())
        }
    };
    let handler = move |headers, body| {
        let answer = answer(headers, body);
        async move {
            let (status, kind, body) = answer.await;
            let status = StatusCode::from_u16(status).unwrap_or_default();
            (status, [("content-type", kind)], body)
        }
    };
    let app = Router::new()
        .route("/v1/messages", post(handler))
        .fallback(|| async { StatusCode::SERVICE_UNAVAILABLE });
    (app, seen)
}

#[tokio::test]
async fn claude_serves_chat_completions_and_is_priced_with_its_cache() -> TestResult {
    let (app, seen) = claude();
    let gw = Gateway::start(app).await?;
    let mut costs = Vec::new();
    for stream in [false, true] {
        let request = hello(&json!({
            "stream": stream, "stream_options": {"include_usage": true}
        }));
        let request = serde_json::to_vec(&request)?;
        let resp = gw
            .post("/v1/chat/completions", "application/json", request)
            .await?;
        assert_eq!(resp.status(), StatusCode::OK);
        let kind = resp.headers()["content-type"].to_str()?.to_owned();
        let body = resp.bytes().await?;
        let usage = if stream {
            assert_eq!(kind, "text/event-stream");
            let last = chunks(&body)?.pop().ok_or("no chunks")?;
            last["usage"].clone()
        } else {
            assert_eq!(kind, "application/json");
            let answer: Value = serde_json::from_slice(&body)?;
            assert_eq!(answer["choices"][0]["message"]["content"], "Hello");
            answer["usage"].clone()
        };
        assert_eq!(usage["prompt_tokens_details"]["cached_tokens"], 4000);

        let turn = gw.turn().await?;
        assert_eq!(turn.usage.cache_read_tokens, 4000);
        assert_eq!(turn.usage.output_tokens, 50);
        assert_eq!(turn.cost_basis, Some(CostBasis::Catalog));
        assert_eq!(turn.request_body["max_tokens"], 64_000);
        costs.push(turn.catalog_cost_usd);
    }
    assert!(costs[0].is_some_and(|cost| cost > 0.0));
    assert_eq!(costs[0], costs[1]);
    let log = seen.lock().map_err(|_| "poisoned")?;
    let headers = &log[0].0;
    assert_eq!(headers["x-api-key"], "sk-ant-real");
    assert_eq!(headers["anthropic-version"], ANTHROPIC_VERSION);
    assert!(headers.get("authorization").is_none());
    Ok(())
}

#[tokio::test]
async fn claude_errors_and_refused_requests_arrive_in_openai_format() -> TestResult {
    let (app, seen) = claude();
    let gw = Gateway::start(app).await?;
    let send = async |extra: Value| -> Result<_, Box<dyn std::error::Error>> {
        let request = serde_json::to_vec(&hello(&extra))?;
        let resp = gw
            .post("/v1/chat/completions", "application/json", request)
            .await?;
        Ok((resp.status().as_u16(), resp.json::<Value>().await?))
    };
    let (status, body) = send(json!({"user": "overload", "stream": true})).await?;
    assert_eq!(status, 529);
    assert_eq!(body["error"]["type"], "overloaded_error");
    assert_eq!(body["error"]["message"], "Overloaded");
    let (status, body) = send(json!({"seed": 1})).await?;
    assert_eq!(status, 400);
    assert!(body["error"]["message"].to_string().contains("'seed'"));
    assert_eq!(seen.lock().map_err(|_| "poisoned")?.len(), 1);
    Ok(())
}

#[tokio::test]
async fn claude_can_stand_in_for_openai_unless_the_request_cannot_be_translated() -> TestResult {
    let (app, seen) = claude();
    let gw = Gateway::start(app).await?;
    let targets = [
        (crate::types::Provider::Openai, "gpt-6-luna"),
        (crate::types::Provider::Anthropic, HAIKU),
    ];
    gw.alias_with_fallbacks("fast", &targets).await?;
    let ask = async |extra: Value| {
        let mut request = hello(&extra);
        request["model"] = json!("fast");
        gw.post(
            "/openai/v1/chat/completions",
            "application/json",
            request.to_string().into_bytes(),
        )
        .await
    };
    let resp = ask(json!({})).await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()[FALLBACK_HEADER],
        format!("anthropic/{HAIKU}")
    );
    let resp = ask(json!({"seed": 1})).await?;
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        gw.fallback_attempts().await,
        [
            "anthropic: served (http_503)",
            "anthropic: unsupported (http_503)"
        ]
    );
    let log = seen.lock().map_err(|_| "poisoned")?;
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].1["model"], HAIKU);
    Ok(())
}
