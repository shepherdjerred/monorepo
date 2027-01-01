//! Codex WebSocket turns longer than any frame buffer.

use super::test_support::*;
use super::*;
use crate::lifecycle::DRAIN_LIMIT;
use futures_util::{SinkExt, StreamExt};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{WebSocketStream, client_async_tls_with_config};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const RATE_LIMITS: &str = r#"{"type":"codex.rate_limits","rate_limits":{"plan_type":"pro","primary":{"used_percent":10.0,"window_minutes":300,"reset_at":1765872000}}}"#;

fn completed(output_tokens: u64) -> String {
    format!(
        r#"{{"type":"response.completed","response":{{"model":"gpt-5.3-codex","service_tier":"priority","usage":{{"input_tokens":500,"output_tokens":{output_tokens},"total_tokens":{}}}}}}}"#,
        500 + output_tokens
    )
}

fn deltas(count: usize) -> Vec<String> {
    vec![r#"{"type":"response.output_text.delta","delta":"x"}"#.to_owned(); count]
}

/// Send `requests` in one session; the upstream answers the nth with `replies[n]`.
async fn codex_session(
    requests: Vec<String>,
    replies: Vec<Vec<String>>,
) -> Result<Arc<MockSinkAndStore>, Box<dyn std::error::Error>> {
    let reply_lengths: Vec<usize> = replies.iter().map(Vec::len).collect();
    let upstream = |mut ws: UpstreamWs| async move {
        for reply in replies {
            if !matches!(ws.next().await, Some(Ok(Message::Text(_)))) {
                return;
            }
            for frame in reply {
                let _ = ws.send(Message::Text(frame.into())).await;
            }
        }
        let _ = ws.close(None).await;
    };
    let mut session = open_session(upstream).await?;
    for (request, reply_length) in requests.into_iter().zip(reply_lengths) {
        session.ws.send(Message::Text(request.into())).await?;
        for _ in 0..reply_length {
            let frame = session.ws.next().await.ok_or("missing upstream frame")??;
            assert!(matches!(frame, Message::Text(_)));
        }
    }
    while session.ws.next().await.is_some() {}
    // Turns are recorded after the client has its answer.
    let servers = std::future::ready(());
    session
        .lifecycle
        .finish_within(DRAIN_LIMIT, &session.stop, servers)
        .await;
    Ok(session.mock)
}

type UpstreamWs = WebSocketStream<tokio_rustls::server::TlsStream<TcpStream>>;

struct Session {
    ws: WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
    mock: Arc<MockSinkAndStore>,
    lifecycle: Lifecycle,
    stop: watch::Sender<bool>,
}

/// Open a session through the proxy to an upstream that behaves as `upstream` says.
async fn open_session<F>(
    upstream: impl FnOnce(UpstreamWs) -> F + Send + 'static,
) -> Result<Session, Box<dyn std::error::Error>>
where
    F: Future<Output = ()> + Send,
{
    let (up_server_cfg, up_client_cfg) = build_mock_upstream_tls("chatgpt.com")?;
    let up_listener = TcpListener::bind("127.0.0.1:0").await?;
    let up_addr = up_listener.local_addr()?;
    tokio::spawn(async move {
        let Ok((tcp, _)) = up_listener.accept().await else {
            return;
        };
        let Ok(tls) = TlsAcceptor::from(up_server_cfg).accept(tcp).await else {
            return;
        };
        if let Ok(ws) = tokio_tungstenite::accept_async(tls).await {
            upstream(ws).await;
        }
    });

    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&crate::tls::INTERCEPTED_HOSTS)?;
    let ca = Arc::new(ca);
    let trust = client_config_trusting_ca(&ca)?;
    let mock = Arc::new(MockSinkAndStore::default());
    let state = Arc::new(
        ConnectProxyState::new(ca, mock.clone(), mock.clone())?
            .with_upstream_overrides(HashMap::from([("chatgpt.com".to_owned(), up_addr)]))
            .with_upstream_client_config(up_client_cfg),
    );
    let lifecycle = state.lifecycle.clone();
    let proxy = TcpListener::bind("127.0.0.1:0").await?;
    let proxy_addr = proxy.local_addr()?;
    let (stop, rx) = watch::channel(false);
    let served = Arc::clone(&state);
    tokio::spawn(async move {
        let _ = ConnectProxy::serve(proxy, served, rx).await;
    });

    let mut tcp = TcpStream::connect(proxy_addr).await?;
    tcp.write_all(b"CONNECT chatgpt.com:443 HTTP/1.1\r\nHost: chatgpt.com:443\r\n\r\n")
        .await?;
    let mut head = [0_u8; 128];
    let n = tcp.read(&mut head).await?;
    assert!(head[..n].starts_with(b"HTTP/1.1 200"));
    let request = "wss://chatgpt.com/backend-api/codex/responses".into_client_request()?;
    let connector = Some(tokio_tungstenite::Connector::Rustls(trust));
    let (ws, _) = client_async_tls_with_config(request, tcp, None, connector).await?;
    Ok(Session {
        ws,
        mock,
        lifecycle,
        stop,
    })
}

#[tokio::test]
async fn a_stopping_gateway_ends_a_session_after_the_turn_in_progress() -> TestResult {
    const REPLY_TAKES: Duration = Duration::from_millis(400);
    for has_turn in [true, false] {
        let mut session = open_session(|mut ws| async move {
            while let Some(Ok(Message::Text(_))) = ws.next().await {
                tokio::time::sleep(REPLY_TAKES).await;
                let _ = ws.send(Message::Text(completed(3).into())).await;
            }
        })
        .await?;
        if has_turn {
            let request = r#"{"type":"response.create","model":"gpt-a"}"#;
            session.ws.send(Message::Text(request.into())).await?;
        }
        tokio::time::sleep(REPLY_TAKES / 4).await;

        let started = Instant::now();
        let client = async {
            let mut texts = 0;
            while let Some(Ok(message)) = session.ws.next().await {
                texts += usize::from(matches!(message, Message::Text(_)));
            }
            texts
        };
        let servers = std::future::ready(());
        let (texts, ()) = tokio::join!(
            client,
            session
                .lifecycle
                .finish_within(DRAIN_LIMIT, &session.stop, servers)
        );
        let turns = usize::from(has_turn);
        assert_eq!(texts, turns);
        assert_eq!(session.mock.spends.lock().await.len(), turns);
        assert_eq!(started.elapsed() >= REPLY_TAKES / 2, has_turn);
    }
    Ok(())
}

#[tokio::test]
async fn completion_after_many_frames_is_recorded() -> TestResult {
    let mut reply = deltas(300);
    reply.push(RATE_LIMITS.to_owned());
    reply.extend(deltas(10));
    reply.push(completed(200));
    let mock = codex_session(
        vec![r#"{"type":"response.create","model":"gpt-5.3-codex","input":"hi"}"#.to_owned()],
        vec![reply],
    )
    .await?;
    let turns = mock.turns.lock().await;
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].model, "gpt-5.3-codex");
    assert_eq!(turns[0].usage.output_tokens, 200);
    assert_eq!(turns[0].usage.service_tier.as_deref(), Some("priority"));
    assert_eq!(turns[0].request_body["input"], "hi");
    assert_eq!(mock.spends.lock().await.len(), 1);
    assert_eq!(mock.quotas.lock().await.len(), 1);
    Ok(())
}

#[tokio::test]
async fn each_turn_of_a_long_session_is_recorded_once() -> TestResult {
    let turn = |tokens| {
        let mut frames = deltas(300);
        frames.push(completed(tokens));
        frames
    };
    let request = |model: &str| format!(r#"{{"type":"response.create","model":"{model}"}}"#);
    let mock = codex_session(
        vec![request("gpt-a"), request("gpt-b")],
        vec![turn(1), turn(2)],
    )
    .await?;
    let turns = mock.turns.lock().await;
    let seen: Vec<_> = turns
        .iter()
        .map(|t| (t.model.as_str(), t.usage.output_tokens))
        .collect();
    assert_eq!(seen, [("gpt-a", 1), ("gpt-b", 2)]);
    assert!(turns.iter().all(|t| t.ttft_ms.is_some()));
    Ok(())
}

#[tokio::test]
async fn a_turn_that_ends_early_is_recorded_when_it_used_tokens_and_never_leaks() -> TestResult {
    let request = |model: &str| {
        format!(r#"{{"type":"response.create","model":"{model}","input":"{model}"}}"#)
    };
    let mock = codex_session(
        vec![
            request("gpt-a"),
            request("gpt-b"),
            r#"{"type":"response.create"}"#.to_owned(),
        ],
        vec![
            vec![completed(7).replace("response.completed", "response.incomplete")],
            vec![r#"{"type":"response.failed","response":{"error":{},"usage":null}}"#.to_owned()],
            vec![completed(9)],
        ],
    )
    .await?;
    let turns = mock.turns.lock().await;
    let seen: Vec<_> = turns
        .iter()
        .map(|t| (t.model.as_str(), t.usage.output_tokens))
        .collect();
    // The third request names no model, so its model comes from its own response.
    assert_eq!(seen, [("gpt-a", 7), ("gpt-5.3-codex", 9)]);
    Ok(())
}
