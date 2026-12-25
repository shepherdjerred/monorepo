//! Fallback chains, the circuit breaker, and the provider-agnostic `/v1` route.

use super::test_support::{Gateway, too_many_values};
use super::*;
use crate::types::CostBasis;
use axum::extract::OriginalUri;
use axum::routing::post;
use serde_json::Value;
use std::sync::Mutex;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

type BoxError = Box<dyn std::error::Error>;
type TestResult = Result<(), BoxError>;

const OPENAI: &str = "/v1/chat/completions";
const GROQ: &str = "/openai/v1/chat/completions";
const GOOGLE: &str = "/v1beta/openai/chat/completions";
const LUNA: (Provider, &str) = (Provider::Openai, "gpt-6-luna");
const OSS: (Provider, &str) = (Provider::Groq, "openai/gpt-oss-120b");
const GEMINI: (Provider, &str) = (Provider::Google, "gemini-3.8-flash");

type Seen = Arc<Mutex<Vec<(String, String, HeaderMap)>>>;

/// One server for every provider, which differ by path. Each path answers with its own status.
fn providers(statuses: &'static [(&'static str, u16)]) -> (Router, Seen) {
    let seen = Seen::default();
    let log = seen.clone();
    let answer = move |OriginalUri(uri): OriginalUri,
                       headers: HeaderMap,
                       axum::Json(body): axum::Json<Value>| {
        let path = uri.path().to_owned();
        let model = body["model"].as_str().unwrap_or_default().to_owned();
        if let Ok(mut log) = log.lock() {
            log.push((path.clone(), model.clone(), headers));
        }
        let status = statuses
            .iter()
            .find(|(at, _)| *at == path)
            .map_or(200, |(_, status)| *status);
        let reply = json!({
            "model": model, "answered_by": path,
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        });
        async move {
            (
                StatusCode::from_u16(status).unwrap_or_default(),
                axum::Json(reply),
            )
        }
    };
    (Router::new().fallback(post(answer)), seen)
}

fn asked(seen: &Seen) -> Result<Vec<String>, BoxError> {
    let mut log = seen.lock().map_err(|_| "poisoned")?;
    Ok(log.drain(..).map(|(path, ..)| path).collect())
}

async fn chat(gw: &Gateway, path: &str, model: &str) -> Result<reqwest::Response, BoxError> {
    let body = json!({"model": model, "messages": [{"role": "user", "content": "hi"}]});
    gw.post(path, "application/json", serde_json::to_vec(&body)?)
        .await
}

#[tokio::test]
async fn a_failed_provider_hands_over_and_the_request_is_charged_once() -> TestResult {
    let (app, seen) = providers(&[(OPENAI, 503), (GROQ, 400)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS, GEMINI])
        .await?;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::OK);
    let header = resp.headers().get(FALLBACK_HEADER).ok_or("no header")?;
    assert_eq!(header.to_str()?, "google/gemini-3.8-flash");

    let headers = {
        let log = seen.lock().map_err(|_| "poisoned")?;
        let models: Vec<_> = log.iter().map(|(_, model, _)| model.as_str()).collect();
        assert_eq!(models, [LUNA.1, OSS.1, GEMINI.1]);
        log.iter()
            .map(|(_, _, headers)| headers.clone())
            .collect::<Vec<_>>()
    };
    for (headers, credential) in
        headers
            .iter()
            .zip(["sk-real-upstream-openai", "gsk-real", "goog-real"])
    {
        assert_eq!(headers["authorization"], format!("Bearer {credential}"));
        assert!(headers.get("x-goog-api-key").is_none());
    }
    assert_eq!(asked(&seen)?, [OPENAI, GROQ, GOOGLE]);
    assert_eq!(
        gw.fallback_attempts().await,
        ["groq: failed (http_503)", "google: served (http_4xx)"]
    );

    let turn = gw.turn().await?;
    assert_eq!(
        (turn.provider, turn.model.as_str(), turn.fallback_count),
        (GEMINI.0, GEMINI.1, 2)
    );
    assert_eq!(turn.request_body["model"], GEMINI.1);
    assert_eq!(gw.spend().await?.details.fallback_count, 2);
    assert_eq!(gw.spend_event_count().await, 1);
    Ok(())
}

#[tokio::test]
async fn a_request_that_is_too_large_is_not_tried_on_another_model() -> TestResult {
    let (app, seen) = providers(&[(OPENAI, 413)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    let path = "/openai/v1/chat/completions";

    // The gateway refuses this one itself.
    let refused = gw
        .post(path, "application/json", too_many_values("fast"))
        .await?;
    assert_eq!(refused.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(asked(&seen)?, Vec::<String>::new());

    // The provider refuses this one.
    let refused = chat(&gw, path, "fast").await?;
    assert_eq!(refused.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(asked(&seen)?, [OPENAI]);
    assert_eq!(gw.fallback_attempts().await, Vec::<String>::new());
    Ok(())
}

#[tokio::test]
async fn the_first_failure_is_returned_when_no_fallback_helps() -> TestResult {
    let (app, _) = providers(&[(OPENAI, 503), (GROQ, 400)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(resp.headers().get(FALLBACK_HEADER).is_none());
    assert_eq!(resp.json::<Value>().await?["answered_by"], OPENAI);
    let turn = gw.turn().await?;
    assert_eq!(turn.provider, LUNA.0);
    assert_eq!((turn.model.as_str(), turn.fallback_count), (LUNA.1, 0));
    assert_eq!(turn.request_body["model"], LUNA.1);

    // The spend row is priced as the first provider's model too, whoever else was asked.
    let spend = gw.spend().await?;
    assert_eq!(spend.provider.as_str(), LUNA.0.as_str());
    assert_eq!((spend.model.as_str(), spend.status_code), (LUNA.1, 503));
    let alone = Gateway::start(providers(&[]).0).await?;
    chat(&alone, "/openai/v1/chat/completions", LUNA.1).await?;
    assert_eq!(spend.cost_usd, alone.spend().await?.cost_usd);
    assert!(spend.cost_usd > 0.0);
    assert_eq!(gw.spend_event_count().await, 1);
    Ok(())
}

/// A `200` whose event stream stops part way, after reporting usage.
async fn broken_stream() -> Result<std::net::SocketAddr, BoxError> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let _ = socket.read(&mut [0; 4096]).await;
            let event = concat!(
                r#"data: {"id":"c1","model":"gpt-6-luna","choices":[],"#,
                r#""usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}"#,
                "\n\n"
            );
            let answer = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\
                 transfer-encoding: chunked\r\n\r\n{:x}\r\n{event}\r\n",
                event.len()
            );
            let _ = socket.write_all(answer.as_bytes()).await;
        }
    });
    Ok(address)
}

#[tokio::test]
async fn an_answer_that_breaks_off_is_charged_once_and_not_asked_for_again() -> TestResult {
    let (app, seen) = providers(&[]);
    let gw = Gateway::start_with_openai_at(broken_stream().await?, app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers().get(FALLBACK_HEADER).is_none());
    assert!(resp.bytes().await.is_err(), "the caller must see it break");

    let turn = gw.turn().await?;
    assert_eq!((turn.provider, turn.fallback_count), (LUNA.0, 0));
    let spend = gw.spend().await?;
    assert_eq!(spend.model, LUNA.1);
    assert_eq!(
        (spend.usage.input_tokens, spend.usage.output_tokens),
        (10, 5)
    );
    assert_eq!(gw.spend_event_count().await, 1);
    assert!(asked(&seen)?.is_empty());
    assert!(gw.fallback_attempts().await.is_empty());
    Ok(())
}

#[tokio::test]
async fn a_request_that_may_have_run_is_never_sent_again() -> TestResult {
    for status in [408, 504, 400] {
        let statuses: &'static [_] = match status {
            408 => &[(OPENAI, 408)],
            504 => &[(OPENAI, 504)],
            _ => &[(OPENAI, 400)],
        };
        let (app, seen) = providers(statuses);
        let gw = Gateway::start(app).await?;
        gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
        let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
        assert_eq!(resp.status().as_u16(), status);
        assert_eq!(asked(&seen)?, [OPENAI]);
    }
    // A fallback that times out ends the chain too.
    let (app, seen) = providers(&[(OPENAI, 503), (GROQ, 504)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS, GEMINI])
        .await?;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(asked(&seen)?, [OPENAI, GROQ]);
    Ok(())
}

#[tokio::test]
async fn a_broken_connection_moves_on_only_if_nothing_was_sent() -> TestResult {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let hang_up = tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let _ = socket.read(&mut [0; 4096]).await;
        }
    });
    let (app, seen) = providers(&[]);
    let gw = Gateway::start_with_openai_at(address, app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
    assert!(asked(&seen)?.is_empty(), "the first provider had it");

    // Nothing listens there any more.
    hang_up.abort();
    let _ = hang_up.await;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(asked(&seen)?, [GROQ]);
    assert_eq!(gw.fallback_attempts().await, ["groq: served (unreachable)"]);
    Ok(())
}

#[tokio::test]
async fn a_restricted_key_cannot_reach_other_models_through_routing() -> TestResult {
    let (app, seen) = providers(&[(OPENAI, 503)]);
    // The key may use the alias and its first target, but not the fallback.
    let gw = Gateway::start_for_models(app, &["fast", LUNA.1]).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    for path in ["/openai/v1/chat/completions", "/v1/chat/completions"] {
        let resp = chat(&gw, path, "fast").await?;
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(asked(&seen)?, [OPENAI]);
    }
    assert_eq!(
        gw.fallback_attempts().await,
        ["groq: denied (http_503)", "groq: denied (http_503)"]
    );
    for model in [OSS.1, GEMINI.1] {
        let resp = chat(&gw, "/v1/chat/completions", model).await?;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }
    assert_eq!(gw.rejection_reasons().await, ["model_denied"; 2]);
    assert!(asked(&seen)?.is_empty());
    Ok(())
}

#[tokio::test]
async fn kill_switches_and_shared_budgets_apply_to_fallbacks() -> TestResult {
    let (app, seen) = providers(&[(OPENAI, 503)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS, GEMINI])
        .await?;
    gw.kill_model(OSS.1).await?;
    gw.set_shared_budget(Some(Provider::Google), 0.0, 0.0)
        .await?;
    chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(asked(&seen)?, [OPENAI]);
    assert_eq!(
        gw.fallback_attempts().await,
        ["groq: denied (http_503)", "google: denied (http_503)"]
    );
    Ok(())
}

#[tokio::test]
async fn a_failing_provider_is_skipped_only_when_something_can_replace_it() -> TestResult {
    let (app, seen) = providers(&[(OPENAI, 500)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    for _ in 0..5 {
        chat(&gw, "/openai/v1/chat/completions", LUNA.1).await?;
    }
    asked(&seen)?;
    let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(asked(&seen)?, [GROQ]);
    assert_eq!(
        gw.fallback_attempts().await,
        ["groq: served (circuit_open)"]
    );
    // Without a usable fallback the provider is still asked.
    chat(&gw, "/openai/v1/chat/completions", LUNA.1).await?;
    gw.kill_model(OSS.1).await?;
    chat(&gw, "/openai/v1/chat/completions", "fast").await?;
    assert_eq!(asked(&seen)?, [OPENAI, OPENAI]);
    Ok(())
}

#[tokio::test]
async fn a_failing_model_does_not_block_its_siblings() -> TestResult {
    const SIBLING: (Provider, &str) = (Provider::Openai, "gpt-6.1-sol");
    let answer = |axum::Json(body): axum::Json<Value>| async move {
        let failing = body["model"] == LUNA.1;
        let status = if failing { 503 } else { 200 };
        (
            StatusCode::from_u16(status).unwrap_or_default(),
            axum::Json(json!({"model": body["model"]})),
        )
    };
    let gw = Gateway::start(Router::new().fallback(post(answer))).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, SIBLING]).await?;
    for _ in 0..7 {
        let resp = chat(&gw, "/openai/v1/chat/completions", "fast").await?;
        assert_eq!(resp.status(), StatusCode::OK);
    }
    let mut attempts = vec!["openai: served (http_503)"; 5];
    attempts.extend(["openai: served (circuit_open)"; 2]);
    assert_eq!(gw.fallback_attempts().await, attempts);
    Ok(())
}

/// Takes requests, reports each one and never answers.
async fn silent() -> Result<(std::net::SocketAddr, tokio::sync::mpsc::Receiver<()>), BoxError> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let (events, seen) = tokio::sync::mpsc::channel(8);
    tokio::spawn(async move {
        let mut open = Vec::new();
        while let Ok((mut socket, _)) = listener.accept().await {
            let _ = socket.read(&mut [0; 4096]).await;
            open.push(socket);
            let _ = events.send(()).await;
        }
    });
    Ok((address, seen))
}

#[tokio::test]
async fn a_provider_that_never_answers_is_skipped_once_callers_have_waited() -> TestResult {
    for (waited, skipped) in [(1, false), (30, true)] {
        let (address, mut events) = silent().await?;
        let gw = Gateway::start_with_openai_at(address, providers(&[]).0).await?;
        gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
        for _ in 0..5 {
            tokio::select! {
                _ = chat(&gw, "/openai/v1/chat/completions", "fast") => return Err("answered".into()),
                _ = events.recv() => {
                    tokio::time::pause();
                    tokio::time::advance(std::time::Duration::from_secs(waited)).await;
                    tokio::time::resume();
                }
            }
            // The request goes on without its caller. Let the gateway notice that they left.
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        tokio::select! {
            resp = chat(&gw, "/openai/v1/chat/completions", "fast") => {
                assert_eq!(resp?.status(), StatusCode::OK);
                assert!(skipped, "callers left after {waited} s");
            }
            _ = events.recv() => assert!(!skipped, "callers waited {waited} s"),
        }
    }
    Ok(())
}

#[tokio::test]
async fn stored_state_does_not_move_to_another_provider() -> TestResult {
    let (app, seen) = providers(&[("/v1/responses", 503)]);
    let gw = Gateway::start(app).await?;
    gw.alias_with_fallbacks("fast", &[LUNA, OSS]).await?;
    let body = json!({"model": "fast", "input": "hi", "previous_response_id": "resp_1"});
    gw.post_json("/openai/v1/responses", &body).await?;
    assert_eq!(asked(&seen)?, ["/v1/responses"]);
    let body = json!({"model": "fast", "input": "hi"});
    gw.post_json("/openai/v1/responses", &body).await?;
    assert_eq!(asked(&seen)?, ["/v1/responses", "/openai/v1/responses"]);
    Ok(())
}

#[tokio::test]
async fn v1_finds_the_provider_from_the_model() -> TestResult {
    let (app, seen) = providers(&[]);
    let gw = Gateway::start(app).await?;
    for ((provider, model), path) in [(LUNA, OPENAI), (OSS, GROQ), (GEMINI, GOOGLE)] {
        let resp = chat(&gw, "/v1/chat/completions", model).await?;
        assert_eq!(resp.status(), StatusCode::OK, "{model}");
        let turn = gw.turn().await?;
        assert_eq!((turn.provider, turn.model.as_str()), (provider, model));
        assert_eq!(turn.endpoint, "/v1/chat/completions");
        assert_eq!(turn.cost_basis, Some(CostBasis::Catalog), "{model}");
        assert_eq!(asked(&seen)?, [path]);
    }
    for (path, model, status) in [
        ("/v1/chat/completions", "no-such-model", 404),
        ("/v1/chat/completions", "grok-4.7", 400),
        ("/v1/responses", "claude-haiku-4-5", 400),
        ("/v1/responses", GEMINI.1, 400),
        ("/v1/embeddings", LUNA.1, 404),
    ] {
        let resp = chat(&gw, path, model).await?;
        assert_eq!(resp.status().as_u16(), status, "{path} {model}");
    }
    let unnamed = gw
        .post_json("/v1/responses", &json!({"input": "hi"}))
        .await?;
    assert!(unnamed.contains("must name a model"), "{unnamed}");
    assert!(asked(&seen)?.is_empty());
    Ok(())
}
