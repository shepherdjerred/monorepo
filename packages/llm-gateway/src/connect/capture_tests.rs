use super::capture::{BodyCapture, CaptureBudget, Shared, finish};
use crate::parsers::{HttpExchange, ParsedExchange, parse_http_exchange};
use crate::types::body_cut::BodyCut;
use chrono::Utc;
use flate2::Compression;
use flate2::write::GzEncoder;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::Write;

mod first_output;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;
const LIMIT: usize = 512;
const BLOCK: usize = 64 * 1024;
const DECODED: usize = 32 * 1024 * 1024;

fn headers(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect()
}

fn captured(headers: &HashMap<String, String>, body: &[u8], chunk: usize) -> Vec<u8> {
    let capture: Shared = BodyCapture::new(headers, LIMIT, &CaptureBudget::default());
    for piece in body.chunks(chunk) {
        if let Ok(mut capture) = capture.lock() {
            capture.read(piece);
        }
    }
    finish(&capture).bytes
}

fn gzip(body: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(body)?;
    encoder.finish()
}

struct Case {
    host: &'static str,
    path: &'static str,
    request: Value,
    events: Vec<Value>,
}

impl Case {
    /// Run the bodies through the capture as a stream split into `chunk` bytes.
    fn parse(&self, compress: bool, chunk: usize) -> std::io::Result<ParsedExchange> {
        let mut request_headers = headers(&[("content-type", "application/json")]);
        let mut response_headers = headers(&[("content-type", "text/event-stream")]);
        let mut request = self.request.to_string().into_bytes();
        let mut response: Vec<u8> = self
            .events
            .iter()
            .flat_map(|event| format!("data: {event}\n\n").into_bytes())
            .collect();
        if compress {
            for headers in [&mut request_headers, &mut response_headers] {
                headers.insert("content-encoding".to_owned(), "gzip".to_owned());
            }
            request = gzip(&request)?;
            response = gzip(&response)?;
        }
        Ok(parse_http_exchange(&HttpExchange {
            host: self.host,
            method: "POST",
            path: self.path,
            status_code: 200,
            request_body: &captured(&request_headers, &request, chunk),
            response_body: &captured(&response_headers, &response, chunk),
            request_headers: &request_headers,
            response_headers: &response_headers,
            caller_host: "box",
            started_at: Utc::now(),
            ended_at: Utc::now(),
        }))
    }
}

fn padding() -> String {
    "x\"{".repeat(LIMIT)
}

fn cases() -> Vec<(Case, (&'static str, u64, u64))> {
    let openai_usage = json!({"input_tokens": 900, "output_tokens": 40});
    vec![
        (
            Case {
                host: "api.anthropic.com",
                path: "/v1/messages",
                request: json!({"messages": [padding()], "model": "claude-a"}),
                events: vec![
                    json!({"type": "message_start", "message": {"model": "claude-a", "usage": {"input_tokens": 900, "output_tokens": 1}}}),
                    json!({"type": "content_block_delta", "delta": {"text": padding()}}),
                    json!({"type": "message_delta", "usage": {"output_tokens": 40}}),
                ],
            },
            ("claude-a", 900, 40),
        ),
        (
            Case {
                host: "chatgpt.com",
                path: "/backend-api/codex/responses",
                request: json!({"input": [padding()], "model": "gpt-a"}),
                events: vec![
                    json!({"type": "response.output_text.delta", "delta": padding()}),
                    json!({"type": "codex.rate_limits", "rate_limits": {"plan_type": "pro"}}),
                    json!({"type": "response.completed", "response": {"output": [padding()], "model": "gpt-a", "usage": openai_usage}}),
                ],
            },
            ("gpt-a", 900, 40),
        ),
        (
            Case {
                host: "daily-cloudcode-pa.googleapis.com",
                path: "/v1internal:streamGenerateContent?alt=sse",
                request: json!({"request": {"contents": [padding()], "sessionId": "s-1"}, "model": "gemini-a"}),
                events: vec![
                    json!({"response": {"candidates": [padding()], "usageMetadata": {"promptTokenCount": 900}}}),
                    json!({"response": {"modelVersion": "gemini-a", "usageMetadata": {"promptTokenCount": 900, "candidatesTokenCount": 40}}}),
                ],
            },
            ("gemini-a", 900, 40),
        ),
        (
            Case {
                host: "api.meta.ai",
                path: "/v1/responses",
                request: json!({"input": [padding()], "model": "muse-a"}),
                events: vec![
                    json!({"type": "response.output_text.delta", "delta": padding()}),
                    json!({"type": "response.done", "response": {"model": "muse-a", "usage": openai_usage}}),
                ],
            },
            ("muse-a", 900, 40),
        ),
    ]
}

#[test]
fn usage_survives_bodies_past_the_limit() -> TestResult {
    for (case, expected) in cases() {
        for (compress, chunk) in [(false, 7), (false, 1 << 20), (true, 5), (true, 1 << 20)] {
            let parsed = case.parse(compress, chunk)?;
            let turn = parsed.turn.ok_or("missing turn")?;
            let actual = (
                turn.model.as_str(),
                turn.usage.input_tokens,
                turn.usage.output_tokens,
            );
            assert_eq!(actual, expected, "{} {compress} {chunk}", case.host);
            if case.host == "chatgpt.com" {
                assert_eq!(
                    parsed.quotas.first().and_then(|q| q.plan_tier.as_deref()),
                    Some("pro")
                );
            }
            if case.host.ends_with("googleapis.com") {
                assert_eq!(turn.caller.session_id.as_deref(), Some("s-1"));
            }
        }
    }
    Ok(())
}

#[test]
fn grok_reported_cost_survives_a_long_response() -> TestResult {
    let case = Case {
        host: "cli-chat-proxy.grok.com",
        path: "/v1/responses",
        request: json!({"model": "grok-a"}),
        events: vec![
            json!({"type": "response.output_text.delta", "delta": padding()}),
            json!({"type": "response.completed", "response": {"cost_in_usd_ticks": 20_000_000_000_u64, "usage": {"input_tokens": 9}}}),
        ],
    };
    let turn = case.parse(false, 100)?.turn.ok_or("missing turn")?;
    assert_eq!(turn.usage.provider_reported_cost_usd, Some(2.0));
    Ok(())
}

#[test]
fn short_bodies_are_kept_whole() -> TestResult {
    let body = br#"{"model":"m","input":"hello"}"#;
    let plain = headers(&[]);
    let gzipped = headers(&[("content-encoding", "gzip")]);
    assert_eq!(captured(&plain, body, 3), body);
    assert_eq!(captured(&gzipped, &gzip(body)?, 3), body);
    // Some clients send the header without compressing.
    assert_eq!(captured(&gzipped, body, 3), body);
    let zstd = headers(&[("content-encoding", "zstd")]);
    assert_eq!(captured(&zstd, body, 3), body);
    Ok(())
}

#[test]
fn an_interrupted_gzip_body_keeps_what_arrived() -> TestResult {
    let events = b"data: {\"type\":\"message_start\"}\n\n".repeat(10);
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&events)?;
    encoder.flush()?;
    let gzipped = headers(&[
        ("content-encoding", "gzip"),
        ("content-type", "text/event-stream"),
    ]);
    assert_eq!(captured(&gzipped, encoder.get_ref(), 9), events);
    Ok(())
}

#[test]
fn a_long_body_without_accounting_fields_is_only_cut() {
    let long = json!({ "text": padding() }).to_string();
    let kept = captured(&headers(&[]), long.as_bytes(), 50);
    assert_eq!(Some(kept.as_slice()), long.as_bytes().get(..LIMIT));
}

/// Compress `head`, then `filler` until the body is `DECODED` bytes long, then `tail`.
fn bomb(head: &str, filler: &str, tail: &str) -> std::io::Result<Vec<u8>> {
    let block = filler.repeat(BLOCK / filler.len());
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(head.as_bytes())?;
    for _ in 0..DECODED / BLOCK {
        encoder.write_all(block.as_bytes())?;
    }
    encoder.write_all(tail.as_bytes())?;
    encoder.finish()
}

/// Feed a compressed body in small pieces; return the most heap it held, and what it kept.
fn peak(content_type: &str, body: &[u8]) -> (usize, String) {
    let headers = headers(&[("content-encoding", "gzip"), ("content-type", content_type)]);
    let capture = BodyCapture::new(&headers, LIMIT, &CaptureBudget::default());
    let mut most = 0;
    for piece in body.chunks(64) {
        if let Ok(mut capture) = capture.lock() {
            capture.read(piece);
            most = most.max(capture.heap_bytes());
        }
    }
    let kept = String::from_utf8_lossy(&finish(&capture).bytes).into_owned();
    (most, kept)
}

#[test]
fn a_highly_compressed_body_uses_little_memory() -> TestResult {
    let end = r#""usage":{"input_tokens":7}}"#;
    let cases = [
        ("a long skipped string", r#"{"text":""#, "a", r#"","#),
        ("a long kept field", r#"{"model":""#, "a", r#"","#),
        ("a long key", r#"{""#, "a", r#"":1,"#),
        ("a long number", r#"{"duration":"#, "1", ","),
        (
            "many values in a kept field",
            r#"{"rate_limits":["#,
            "[0],",
            "0],",
        ),
        ("many skipped fields", "{", r#""text":"a","#, ""),
    ];
    for (name, head, filler, tail) in cases {
        let body = bomb(head, filler, &format!("{tail}{end}"))?;
        assert!(body.len() * 100 < DECODED, "{name}: {}", body.len());
        let (most, kept) = peak("application/json", &body);
        assert!(most < 512 * 1024, "{name}: {most} bytes");
        assert!(kept.contains(r#""input_tokens":7"#), "{name}: {kept}");
    }
    let (most, _) = peak("application/json", &bomb("", "[", "")?);
    assert!(most < 512 * 1024, "deep nesting: {most} bytes");
    Ok(())
}

/// The most a body can make the capture hold: every field of every kind of event, each as large as
/// is kept, and of the shape that grows most when parsed.
#[test]
fn a_body_of_large_accounting_fields_has_a_fixed_limit() -> TestResult {
    // As many objects as a field may have. More would drop the field.
    let dense = format!("[{}{{}}]", r#"{"":0},"#.repeat(75));
    let object = |keys: &[&str]| {
        let fields: Vec<_> = keys
            .iter()
            .map(|key| format!(r#""{key}":{dense}"#))
            .collect();
        fields.join(",")
    };
    let shared = [
        "usage",
        "usageMetadata",
        "model",
        "modelVersion",
        "service_tier",
    ];
    let root = object(&[&shared[..], &["x_groq", "duration", "rate_limits"]].concat());
    let nested = object(&shared);
    use std::fmt::Write as _;
    let mut events = String::new();
    for kind in 0..20 {
        let _ = write!(
            events,
            "data: {{\"type\":\"{kind}\",{root},\"response\":{{{nested}}},\"message\":{{{nested}}}}}\n\n"
        );
    }
    let (most, _) = peak("text/event-stream", &gzip(events.as_bytes())?);
    assert!(most < 12 * 1024 * 1024, "{most} bytes");
    Ok(())
}

#[test]
fn bodies_share_a_budget_and_keep_their_usage_without_it() -> TestResult {
    const BODY: usize = 64 * 1024;
    let budget = CaptureBudget::new(2 * BODY);
    let headers = headers(&[("content-type", "application/json")]);
    let text = "x".repeat(BODY - 60);
    let body = json!({"a": text, "usage": {"input_tokens": 7}}).to_string();
    let capture = || {
        let capture = BodyCapture::new(&headers, BODY, &budget);
        if let Ok(mut capture) = capture.lock() {
            for piece in body.as_bytes().chunks(1000) {
                capture.read(piece);
            }
        }
        finish(&capture)
    };
    let whole = [capture(), capture()];
    assert!(whole.iter().all(|kept| kept.bytes == body.as_bytes()));
    let kept: Value = serde_json::from_slice(&capture().bytes)?;
    assert_eq!(
        kept,
        json!({"truncated": true, "usage": {"input_tokens": 7}})
    );
    assert_eq!(capture().cut, Some(BodyCut::CaptureFull));
    assert!(whole.iter().all(|kept| kept.cut.is_none()));
    drop(whole);
    assert_eq!(capture().bytes, body.as_bytes());
    Ok(())
}
