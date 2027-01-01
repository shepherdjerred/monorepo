//! When a stream's first output counts as seen, and that reading it never changes what is relayed.

use super::super::test_support::*;
use super::super::*;
use super::{TestResult, gzip, headers, padding};
use crate::connect::capture::{BodyCapture, CaptureBudget, Captured};
use crate::tls::INTERCEPTED_HOSTS;
use crate::types::CapturedTurn;
use chrono::Utc;
use flate2::Compression;
use flate2::write::GzEncoder;
use http_body_util::StreamBody;
use hyper::body::Frame;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::mpsc;

const HOST: &str = "api.anthropic.com";

/// The chunks of a stream that sends each event at once, as a server does.
fn chunks(events: &[Value], compress: bool) -> io::Result<Vec<Vec<u8>>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    events
        .iter()
        .map(|event| {
            let text = format!("data: {event}\n\n").into_bytes();
            if !compress {
                return Ok(text);
            }
            encoder.write_all(&text)?;
            encoder.flush()?;
            Ok(std::mem::take(encoder.get_mut()))
        })
        .collect()
}

/// Read `chunks` with a pause between them, and return the index of the one that had output.
fn first_output(content_type: &str, compress: bool, chunks: &[Vec<u8>]) -> Option<usize> {
    let encoding = if compress { "gzip" } else { "identity" };
    let headers = headers(&[
        ("content-type", content_type),
        ("content-encoding", encoding),
    ]);
    let capture = BodyCapture::new(&headers, super::LIMIT, &CaptureBudget::default());
    let mut read = Vec::new();
    for chunk in chunks {
        if let Ok(mut capture) = capture.lock() {
            capture.read(chunk);
        }
        read.push(Utc::now());
        std::thread::sleep(Duration::from_millis(2));
    }
    let seen = super::finish(&capture).first_output_at?;
    read.iter().position(|end| seen <= *end)
}

#[test]
fn output_counts_when_its_event_arrives() -> TestResult {
    let delta = json!({"type": "response.output_text.delta", "delta": "a"});
    let agy = |text: &str| json!({"response": {"candidates": [{"content": {"parts": [{"text": text}]}}]}});
    let streams = [
        (
            json!({"type": "message_start", "message": {"model": "claude-a", "usage": {"input_tokens": 1}}}),
            json!({"type": "content_block_delta", "delta": {"text": "a"}}),
        ),
        (
            json!({"type": "response.created", "response": {"model": "gpt-a"}}),
            delta.clone(),
        ),
        (agy(""), agy("a")),
        // The first output comes after the capture stopped keeping text.
        (json!({"type": "ping", "padding": padding()}), delta),
    ];
    for (start, output) in streams {
        let ping = json!({"type": "ping"});
        for compress in [false, true] {
            let events = [&start, &ping, &output, &ping, &output].map(Clone::clone);
            let seen = first_output("text/event-stream", compress, &chunks(&events, compress)?);
            assert_eq!(seen, Some(2), "{output} {compress}");
            let seen = first_output(
                "text/event-stream",
                compress,
                &chunks(&[start.clone(), ping.clone()], compress)?,
            );
            assert_eq!(seen, None, "{start} {compress}");
        }
    }
    Ok(())
}

#[test]
fn only_streams_have_a_first_output() -> TestResult {
    let whole = json!({"content": [{"type": "text", "text": "a"}], "usage": {"output_tokens": 1}})
        .to_string();
    let array = r#"[{"candidates":[{"content":{"parts":[{"text":"a"}]}}]},{"usageMetadata":{}}]"#;
    for (body, expected) in [(whole.as_str(), None), (array, Some(0))] {
        for compress in [false, true] {
            let body = if compress {
                gzip(body.as_bytes())?
            } else {
                body.as_bytes().to_vec()
            };
            assert_eq!(
                first_output("application/json", compress, &[body]),
                expected
            );
        }
    }
    let event = chunks(&[json!({"type": "content_block_delta"})], false)?;
    let headers = headers(&[
        ("content-type", "text/event-stream"),
        ("content-encoding", "br"),
    ]);
    let capture = BodyCapture::new(&headers, super::LIMIT, &CaptureBudget::default());
    if let Ok(mut capture) = capture.lock() {
        capture.read(&event.concat());
    }
    assert_eq!(super::finish(&capture).first_output_at, None);
    Ok(())
}

#[test]
fn a_clock_set_back_leaves_no_time() -> TestResult {
    let output_at = Utc::now();
    let mut response = Captured::default();
    response.first_output_at = Some(output_at);
    let (case, _) = super::cases().into_iter().next().ok_or("no case")?;
    let mut parsed = case.parse(false, 100)?;
    for (offset, expected) in [(-40, Some(40)), (40, None)] {
        let started_at = output_at + chrono::Duration::milliseconds(offset);
        response.set_ttft(&mut parsed, started_at);
        let turn = parsed.turn.as_ref().ok_or("missing turn")?;
        assert_eq!(turn.ttft_ms, expected);
    }
    Ok(())
}

/// A client that reads `first` before the upstream sends `rest`. Returns the turn, how long the
/// client waited for `first`, and how long the whole response took, in milliseconds.
async fn relay(
    compress: bool,
    first: Vec<u8>,
    rest: Vec<u8>,
) -> TestResult<(CapturedTurn, u64, u64)> {
    let (server, client) = build_mock_upstream_tls(HOST)?;
    let upstream = TcpListener::bind("127.0.0.1:0").await?;
    let address = upstream.local_addr()?;
    let (sent, body) = mpsc::unbounded_channel::<Result<Frame<Bytes>, Infallible>>();
    let body = Arc::new(std::sync::Mutex::new(Some(body)));
    tokio::spawn(async move {
        let (tcp, _) = upstream.accept().await?;
        let tls = TlsAcceptor::from(server).accept(tcp).await?;
        let service = service_fn(move |_: Request<Incoming>| {
            let body = body.lock().ok().and_then(|mut body| body.take());
            async move {
                let mut body = body.ok_or("only one request")?;
                let body = futures_util::stream::poll_fn(move |cx| body.poll_recv(cx));
                Response::builder()
                    .header("content-type", "text/event-stream")
                    .header(
                        "content-encoding",
                        if compress { "gzip" } else { "identity" },
                    )
                    .body(StreamBody::new(body))
                    .map_err(|_| "invalid response")
            }
        });
        let _ = hyper::server::conn::http1::Builder::new()
            .serve_connection(TokioIo::new(tls), service)
            .await;
        Ok::<_, io::Error>(())
    });

    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let trust = client_config_trusting_ca(&ca)?;
    let mock = Arc::new(MockSinkAndStore::default());
    let state = ConnectProxyState::new(Arc::new(ca), mock.clone(), mock.clone())?
        .with_upstream_overrides(HashMap::from([(HOST.to_owned(), address)]))
        .with_upstream_client_config(client);
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy = listener.local_addr()?;
    let (stop, stopped) = watch::channel(false);
    tokio::spawn(ConnectProxy::serve(listener, Arc::new(state), stopped));

    let mut tcp = TcpStream::connect(proxy).await?;
    tcp.write_all(format!("CONNECT {HOST}:443 HTTP/1.1\r\n\r\n").as_bytes())
        .await?;
    let mut head = [0_u8; 128];
    let read = tcp.read(&mut head).await?;
    assert!(head[..read].starts_with(b"HTTP/1.1 200"));
    let tls = TlsConnector::from(trust)
        .connect(ServerName::try_from(HOST)?, tcp)
        .await?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(tls)).await?;
    tokio::spawn(connection);

    let started = std::time::Instant::now();
    let elapsed = || u64::try_from(started.elapsed().as_millis());
    sent.send(Ok(Frame::data(Bytes::from(first.clone()))))?;
    let request = Request::post("/v1/messages")
        .header("host", HOST)
        .body(Full::new(Bytes::from_static(br#"{"model":"claude-a"}"#)))?;
    let mut reply = sender.send_request(request).await?.into_body();
    let mut received = Vec::new();
    while received.len() < first.len() {
        let frame = reply.frame().await.ok_or("the response ended early")??;
        received.extend_from_slice(&frame.into_data().map_err(|_| "expected data")?);
    }
    let waited = elapsed()?;
    tokio::time::sleep(Duration::from_millis(100)).await;
    sent.send(Ok(Frame::data(Bytes::from(rest.clone()))))?;
    drop(sent);
    received.extend_from_slice(&reply.collect().await?.to_bytes());
    let took = elapsed()?;
    assert_eq!(
        received,
        [first, rest].concat(),
        "the client gets every byte"
    );

    for _ in 0..100 {
        let popped = mock.turns.lock().await.pop();
        if let Some(turn) = popped {
            let _ = stop.send(true);
            return Ok((turn, waited, took));
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    Err("no turn was recorded".into())
}

fn answer() -> [Value; 3] {
    [
        json!({"type": "message_start", "message": {"model": "claude-a", "usage": {"input_tokens": 9}}}),
        json!({"type": "content_block_delta", "delta": {"text": "a"}}),
        json!({"type": "message_delta", "usage": {"output_tokens": 4}}),
    ]
}

#[tokio::test]
async fn a_subscription_stream_records_its_time_to_first_token() -> TestResult {
    for compress in [false, true] {
        let chunks = chunks(&answer(), compress)?;
        let (first, rest) = chunks.split_at(2);
        let (turn, waited, took) = relay(compress, first.concat(), rest.concat()).await?;
        assert_eq!(turn.usage.output_tokens, 4);
        let ttft = turn.ttft_ms.ok_or("no time to first token")?;
        assert!(ttft <= waited && waited < took, "{ttft} {waited} {took}");
    }
    Ok(())
}

#[tokio::test]
async fn a_body_the_gateway_cannot_read_reaches_the_client_unchanged() -> TestResult {
    let chunks = chunks(&answer(), true)?;
    let (first, rest) = chunks.split_at(2);
    // Broken before any output, and broken after it.
    let (turn, _, _) = relay(true, vec![0xff; 64], rest.concat()).await?;
    assert_eq!(turn.ttft_ms, None);
    let broken = [&[0xff; 64][..], &rest.concat()].concat();
    let (turn, waited, _) = relay(true, first.concat(), broken).await?;
    assert!(turn.ttft_ms.is_some_and(|ttft| ttft <= waited));
    Ok(())
}
