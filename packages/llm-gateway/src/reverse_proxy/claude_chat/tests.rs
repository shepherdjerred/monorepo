use super::*;
use serde_json::json;

pub(super) type TestResult = Result<(), Box<dyn std::error::Error>>;

pub(super) const HAIKU: &str = "claude-haiku-4-5";

fn translate(request: Value) -> Result<Value, GatewayError> {
    translate_request(request, None).map(|request| request.body)
}

#[test]
fn a_refusal_is_carried_over_when_there_is_one() -> TestResult {
    for (refusal, expected) in [
        (json!(null), json!([{"type": "text", "text": "x"}])),
        (json!(""), json!([{"type": "text", "text": "x"}])),
        (
            json!("No."),
            json!([{"type": "text", "text": "x"}, {"type": "text", "text": "No."}]),
        ),
    ] {
        let body = translate(hello(&json!({"messages": [
            {"role": "user", "content": "hi"},
            {"role": "assistant", "content": "x", "refusal": refusal},
            {"role": "user", "content": "why?"}
        ]})))?;
        assert_eq!(body["messages"][1]["content"], expected, "{refusal}");
    }
    Ok(())
}

#[test]
fn an_answer_without_content_is_left_out() -> TestResult {
    let user = |text| json!({"role": "user", "content": text});
    let empty = json!([{"type": "text", "text": ""}, {"type": "refusal", "refusal": ""}]);
    for content in [json!(""), json!(null), json!([]), empty] {
        let body = translate(hello(&json!({"messages": [
            user("hi"),
            {"role": "assistant", "content": content, "refusal": null},
            user("still there?")
        ]})))?;
        let turns = body["messages"].as_array().ok_or("no messages")?;
        let roles: Vec<_> = turns.iter().map(|turn| &turn["role"]).collect();
        assert_eq!(roles, ["user", "user"], "{content}");
    }
    Ok(())
}

#[test]
fn a_schema_keeps_the_order_of_its_properties() -> TestResult {
    let mut request = serde_json::from_str::<Value>(
        r#"{"response_format": {"type": "json_schema", "json_schema": {"name": "out", "schema": {
            "type": "object", "properties": {"reasoning": {}, "answer": {}}
        }}}}"#,
    )?;
    request["messages"] = hello(&json!({}))["messages"].clone();
    request["model"] = json!(HAIKU);
    let sent = translate(request)?.to_string();
    assert!(
        sent.contains(r#""properties":{"reasoning":{},"answer":{}}"#),
        "{sent}"
    );
    Ok(())
}

#[test]
fn a_stream_is_complete_only_after_its_last_event() -> TestResult {
    let mut complete = ChunkTranslator::new(false, 7);
    complete.push(EVENTS.as_bytes());
    assert!(complete.end().is_empty());

    // The last line needs no line break to count.
    let mut unterminated = ChunkTranslator::new(false, 7);
    let mut answer = unterminated.push(EVENTS.trim_end().as_bytes());
    answer.extend(unterminated.end());
    assert!(answer.ends_with(b"data: [DONE]\n\n"));

    let mut nothing = ChunkTranslator::new(false, 7);
    let error = chunks(&nothing.end())?;
    assert_eq!(error[0]["error"]["message"], "Claude's stream ended early");
    assert!(nothing.end().is_empty(), "reported once");
    Ok(())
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

pub(super) fn hello(extra: &Value) -> Value {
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

    let parameters = json!({"type": "object", "properties": {"cache_control": {}}});
    let body = translate(hello(&json!({
        "messages": [
            {"role": "user", "content": "hi"},
            {"role": "assistant", "content": "hello"},
            {"role": "user", "content": "bye"}
        ],
        "tools": [{"type": "function", "function": {"name": "f", "parameters": parameters}}]
    })))?;
    assert_eq!(
        body["cache_control"],
        json!({"type": "ephemeral"}),
        "only a field name"
    );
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
        (json!({"temperature": -1}), "'temperature'"),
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
        (
            message(json!({"role": "assistant", "content": "x", "refusal": 123})),
            "'refusal'",
        ),
        (
            message(json!({"role": "assistant", "content": "x", "refusal": true})),
            "'refusal'",
        ),
        (message(json!({"role": "user", "content": ""})), "'user'"),
        (user_part(json!({"type": "text", "text": ""})), "'user'"),
        (
            json!({"messages": [
                {"role": "user", "content": "hi"}, {"role": "developer", "content": ""}
            ]}),
            "'system'",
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
fn an_incomplete_tool_call_is_an_error_and_not_a_call() -> TestResult {
    for (missing, in_stream) in [("id", true), ("name", true), ("input", false)] {
        let mut block = json!({"type": "tool_use", "id": "t1", "name": "f", "input": {}});
        block
            .as_object_mut()
            .and_then(|block| block.remove(missing))
            .ok_or("no such field")?;
        let whole = json!({"content": [block], "stop_reason": "tool_use"});
        let answer = translate_response(&serde_json::to_vec(&whole)?, 7);
        assert!(
            matches!(answer, Err(GatewayError::Upstream(_))),
            "{missing}"
        );
        if in_stream {
            let start = json!({"type": "content_block_start", "content_block": block});
            let sent = ChunkTranslator::new(false, 7).push(format!("data: {start}\n").as_bytes());
            let error = chunks(&sent)?;
            assert_eq!(
                error[0]["error"]["message"],
                "Claude sent an unreadable tool call"
            );
        }
    }
    Ok(())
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

pub(super) const EVENTS: &str = concat!(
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

pub(super) fn chunks(stream: &[u8]) -> Result<Vec<Value>, Box<dyn std::error::Error>> {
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

#[test]
fn an_unreadable_stream_ends_with_an_error() -> TestResult {
    let start = br#"data: {"type":"message_start","message":{"id":"msg_1","model":"m"}}"#;
    let rest = b"\n\ndata: {\"type\":\"message_stop\"}\n\n";
    let too_long = [b"data: ".as_slice(), &vec![b'x'; stream::MAX_LINE_BYTES]].concat();
    for (broken, reason) in [
        (b"data: {\"type\":\"content_block".as_slice(), "unreadable"),
        (&too_long, "too long"),
    ] {
        let mut translator = ChunkTranslator::new(true, 7);
        let mut out = translator.push(&[start.as_slice(), b"\n\n"].concat());
        for part in broken.chunks(broken.len() / 2) {
            out.extend(translator.push(part));
        }
        out.extend(translator.push(rest));
        let chunks = chunks(&out)?;
        assert_eq!(chunks.len(), 2, "{reason}");
        let message = chunks[1]["error"]["message"].as_str().unwrap_or_default();
        assert!(message.contains(reason), "{message}");
        assert!(!out.ends_with(b"[DONE]\n\n"));
    }
    Ok(())
}
