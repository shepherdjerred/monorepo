use super::test_support::*;
use super::*;
use crate::tls::INTERCEPTED_HOSTS;
use crate::types::Provider;
use http::HeaderMap;
use std::sync::Mutex;
use tokio_tungstenite::client_async_tls_with_config;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

#[tokio::test]
async fn blind_tunnels_non_intercepted_host_without_mitm() -> Result<(), Box<dyn std::error::Error>>
{
    let echo_listener = TcpListener::bind("127.0.0.1:0").await?;
    let echo_addr = echo_listener.local_addr()?;
    tokio::spawn(async move {
        if let Ok((mut s, _)) = echo_listener.accept().await {
            let mut buf = [0_u8; 64];
            if let Ok(n) = s.read(&mut buf).await {
                let _ = s.write_all(&buf[..n]).await;
            }
        }
    });

    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let mock = Arc::new(MockSinkAndStore::default());
    let mut overrides = HashMap::new();
    overrides.insert("example.com".to_owned(), echo_addr);
    let state = Arc::new(
        ConnectProxyState::new(Arc::new(ca), mock.clone(), mock.clone())?
            .with_upstream_overrides(overrides),
    );

    let proxy_listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy_addr = proxy_listener.local_addr()?;
    let (tx, rx) = watch::channel(false);
    tokio::spawn(async move {
        let _ = ConnectProxy::serve(proxy_listener, state, rx).await;
    });

    let mut client = TcpStream::connect(proxy_addr).await?;
    client
        .write_all(b"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")
        .await?;

    let mut resp_buf = [0_u8; 128];
    let n = client.read(&mut resp_buf).await?;
    let head = std::str::from_utf8(&resp_buf[..n])?;
    assert!(head.starts_with("HTTP/1.1 200 Connection Established"));

    client.write_all(b"ping-no-mitm").await?;
    let mut echo_buf = [0_u8; 64];
    let m = client.read(&mut echo_buf).await?;
    assert_eq!(&echo_buf[..m], b"ping-no-mitm");
    assert!(mock.turns.lock().await.is_empty());

    let _ = tx.send(true);
    Ok(())
}

#[tokio::test]
async fn intercepts_claude_sse_through_connect_proxy() -> Result<(), Box<dyn std::error::Error>> {
    let (up_server_cfg, up_client_cfg) = build_mock_upstream_tls("api.anthropic.com")?;
    let up_listener = TcpListener::bind("127.0.0.1:0").await?;
    let up_addr = up_listener.local_addr()?;

    tokio::spawn(async move {
        if let Ok((tcp, _)) = up_listener.accept().await
            && let Ok(tls) = TlsAcceptor::from(up_server_cfg).accept(tcp).await
        {
            let svc = service_fn(|_req: Request<Incoming>| async move {
                let sse = concat!(
                    "event: message_start\n",
                    "data: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-sonnet-4-5-20250929\",\"usage\":{\"input_tokens\":100,\"cache_read_input_tokens\":50,\"cache_creation_input_tokens\":25,\"output_tokens\":1}}}\n\n",
                    "event: message_delta\n",
                    "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":40}}\n\n"
                );
                Ok::<_, Infallible>(
                    Response::builder()
                        .status(StatusCode::OK)
                        .header("content-type", "text/event-stream")
                        .header("anthropic-ratelimit-unified-5h-utilization", "0.25")
                        .header("anthropic-ratelimit-unified-5h-reset", "1765872000")
                        .body(Full::new(Bytes::from(sse)))
                        .unwrap_or_else(|_| Response::new(Full::new(Bytes::new()))),
                )
            });
            let _ = AutoServerBuilder::new(TokioExecutor::new())
                .serve_connection(TokioIo::new(tls), svc)
                .await;
        }
    });

    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let ca = Arc::new(ca);
    let client_trust_proxy = client_config_trusting_ca(&ca)?;
    let mock = Arc::new(MockSinkAndStore::default());
    let mut overrides = HashMap::new();
    overrides.insert("api.anthropic.com".to_owned(), up_addr);

    let state = Arc::new(
        ConnectProxyState::new(Arc::clone(&ca), mock.clone(), mock.clone())?
            .with_upstream_overrides(overrides)
            .with_upstream_client_config(up_client_cfg),
    );

    let proxy_listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy_addr = proxy_listener.local_addr()?;
    let (tx, rx) = watch::channel(false);
    tokio::spawn(async move {
        let _ = ConnectProxy::serve(proxy_listener, state, rx).await;
    });

    let mut tcp = TcpStream::connect(proxy_addr).await?;
    tcp.write_all(
        b"CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: api.anthropic.com:443\r\nX-Gateway-Host: test-box\r\n\r\n",
    )
    .await?;
    let mut resp_buf = [0_u8; 128];
    let n = tcp.read(&mut resp_buf).await?;
    assert!(
        std::str::from_utf8(&resp_buf[..n])?.starts_with("HTTP/1.1 200 Connection Established")
    );

    let connector = TlsConnector::from(client_trust_proxy);
    let sni = ServerName::try_from("api.anthropic.com".to_owned())?;
    let client_tls = connector.connect(sni, tcp).await?;

    let (mut sender, conn) =
        hyper::client::conn::http1::handshake(TokioIo::new(client_tls)).await?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let req = Request::builder()
        .method(Method::POST)
        .uri("/v1/messages")
        .header("host", "api.anthropic.com")
        .header("x-claude-code-session-id", "sess-e2e-1")
        .body(Full::new(Bytes::from(
            r#"{"model":"claude-sonnet-4-5","stream":true}"#,
        )))?;
    let resp = sender.send_request(req).await?;
    assert_eq!(resp.status(), StatusCode::OK);
    let body_bytes = resp.into_body().collect().await?.to_bytes();
    assert!(std::str::from_utf8(&body_bytes)?.contains("message_delta"));

    // Allow spawned telemetry emission task to complete
    for _ in 0..20 {
        if !mock.turns.lock().await.is_empty() && !mock.quotas.lock().await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }

    let turns = mock.turns.lock().await;
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].provider, Provider::Anthropic);
    assert_eq!(turns[0].caller.host, "test-box");
    assert_eq!(turns[0].caller.session_id.as_deref(), Some("sess-e2e-1"));
    assert_eq!(turns[0].usage.input_tokens, 100);
    assert_eq!(turns[0].usage.output_tokens, 40);

    let quotas = mock.quotas.lock().await;
    assert_eq!(quotas.len(), 1);
    assert!((quotas[0].windows[0].used_percent - 25.0).abs() < 1e-6);

    let _ = tx.send(true);
    Ok(())
}

#[tokio::test]
async fn intercepts_codex_websocket_through_connect_proxy() -> Result<(), Box<dyn std::error::Error>>
{
    let (up_server_cfg, up_client_cfg) = build_mock_upstream_tls("chatgpt.com")?;
    let up_listener = TcpListener::bind("127.0.0.1:0").await?;
    let up_addr = up_listener.local_addr()?;

    tokio::spawn(async move {
        if let Ok((tcp, _)) = up_listener.accept().await
            && let Ok(tls) = TlsAcceptor::from(up_server_cfg).accept(tcp).await
            && let Ok(mut ws) = tokio_tungstenite::accept_async(tls).await
            && let Some(Ok(Message::Text(_))) = ws.next().await
        {
            let _ = ws
                .send(Message::Text(
                    r#"{"type":"codex.rate_limits","rate_limits":{"plan_type":"pro","primary":{"used_percent":10.0,"window_minutes":300,"reset_at":1765872000}}}"#.into(),
                ))
                .await;
            let _ = ws
                .send(Message::Text(
                    r#"{"type":"response.completed","response":{"model":"gpt-5.3-codex","usage":{"input_tokens":500,"input_tokens_details":{"cached_tokens":100},"output_tokens":200,"output_tokens_details":{"reasoning_tokens":50},"total_tokens":700}}}"#.into(),
                ))
                .await;
            let _ = ws.close(None).await;
        }
    });

    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let ca = Arc::new(ca);
    let client_trust_proxy = client_config_trusting_ca(&ca)?;
    let mock = Arc::new(MockSinkAndStore::default());
    let mut overrides = HashMap::new();
    overrides.insert("chatgpt.com".to_owned(), up_addr);

    let state = Arc::new(
        ConnectProxyState::new(Arc::clone(&ca), mock.clone(), mock.clone())?
            .with_upstream_overrides(overrides)
            .with_upstream_client_config(up_client_cfg),
    );

    let proxy_listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy_addr = proxy_listener.local_addr()?;
    let (tx, rx) = watch::channel(false);
    tokio::spawn(async move {
        let _ = ConnectProxy::serve(proxy_listener, state, rx).await;
    });

    let mut tcp = TcpStream::connect(proxy_addr).await?;
    tcp.write_all(
        b"CONNECT chatgpt.com:443 HTTP/1.1\r\nHost: chatgpt.com:443\r\nX-Gateway-Host: ws-box\r\n\r\n",
    )
    .await?;
    let mut resp_buf = [0_u8; 128];
    let n = tcp.read(&mut resp_buf).await?;
    assert!(
        std::str::from_utf8(&resp_buf[..n])?.starts_with("HTTP/1.1 200 Connection Established")
    );

    let mut ws_req = "wss://chatgpt.com/backend-api/codex/responses".into_client_request()?;
    ws_req
        .headers_mut()
        .insert("thread-id", "thr-ws-1".parse()?);
    let (mut ws, _) = client_async_tls_with_config(
        ws_req,
        tcp,
        None,
        Some(tokio_tungstenite::Connector::Rustls(client_trust_proxy)),
    )
    .await?;

    ws.send(Message::Text(
        r#"{"type":"response.create","model":"gpt-5.3-codex"}"#.into(),
    ))
    .await?;

    let mut received = 0_usize;
    while let Some(Ok(msg)) = ws.next().await {
        if matches!(msg, Message::Text(_)) {
            received += 1;
        }
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }
    assert_eq!(received, 2);

    for _ in 0..20 {
        if !mock.turns.lock().await.is_empty() && !mock.quotas.lock().await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }

    let turns = mock.turns.lock().await;
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].provider, Provider::Openai);
    assert_eq!(turns[0].caller.host, "ws-box");
    assert_eq!(turns[0].caller.session_id.as_deref(), Some("thr-ws-1"));
    assert_eq!(turns[0].usage.input_tokens, 500);
    assert_eq!(turns[0].usage.cached_input_tokens, 100);
    assert_eq!(turns[0].usage.output_tokens, 200);
    assert_eq!(turns[0].usage.reasoning_tokens, 50);

    let quotas = mock.quotas.lock().await;
    assert_eq!(quotas.len(), 1);
    assert_eq!(quotas[0].plan_tier.as_deref(), Some("pro"));

    let _ = tx.send(true);
    Ok(())
}

#[tokio::test]
async fn intercepts_http2_requests_with_scheme_authority_and_grpc_te_trailers()
-> Result<(), Box<dyn std::error::Error>> {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let (_, _, upstream_ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let upstream_srv_cfg = upstream_ca.server_config_for_host("chatgpt.com").await?;
    let up_client_cfg = client_config_trusting_ca(&upstream_ca)?;

    let seen_te = Arc::new(Mutex::new(None::<String>));
    let seen_authority = Arc::new(Mutex::new(None::<String>));
    let seen_te_srv = Arc::clone(&seen_te);
    let seen_authority_srv = Arc::clone(&seen_authority);

    let up_listener = TcpListener::bind("127.0.0.1:0").await?;
    let up_addr = up_listener.local_addr()?;
    tokio::spawn(async move {
        let acceptor = TlsAcceptor::from(upstream_srv_cfg);
        if let Ok((stream, _)) = up_listener.accept().await
            && let Ok(tls) = acceptor.accept(stream).await
        {
            let svc = service_fn(move |req: Request<Incoming>| {
                let seen_te_inner = Arc::clone(&seen_te_srv);
                let seen_auth_inner = Arc::clone(&seen_authority_srv);
                async move {
                    if let Some(te) = req.headers().get("te").and_then(|v| v.to_str().ok())
                        && let Ok(mut guard) = seen_te_inner.lock()
                    {
                        *guard = Some(te.to_owned());
                    }
                    if let Some(auth) = req.uri().authority()
                        && let Ok(mut guard) = seen_auth_inner.lock()
                    {
                        *guard = Some(auth.as_str().to_owned());
                    }
                    let resp = Response::builder()
                        .status(StatusCode::OK)
                        .header("content-type", "application/json")
                        .body(
                            Full::new(Bytes::from_static(br#"{"ok":true}"#))
                                .map_err(|never| match never {})
                                .boxed(),
                        )
                        .unwrap_or_else(|_| {
                            Response::new(
                                Empty::<Bytes>::new()
                                    .map_err(|never| match never {})
                                    .boxed(),
                            )
                        });
                    Ok::<_, Infallible>(resp)
                }
            });
            let _ = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
                .serve_connection(TokioIo::new(tls), svc)
                .await;
        }
    });

    let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let ca = Arc::new(ca);
    let mut client_trust_proxy = (*client_config_trusting_ca(&ca)?).clone();
    client_trust_proxy.alpn_protocols = vec![b"h2".to_vec()];
    let client_trust_proxy = Arc::new(client_trust_proxy);

    let mock = Arc::new(MockSinkAndStore::default());
    let mut overrides = HashMap::new();
    overrides.insert("chatgpt.com".to_owned(), up_addr);
    let state = Arc::new(
        ConnectProxyState::new(Arc::clone(&ca), mock.clone(), mock.clone())?
            .with_upstream_overrides(overrides)
            .with_upstream_client_config(up_client_cfg),
    );

    let proxy_listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy_addr = proxy_listener.local_addr()?;
    let (tx, rx) = watch::channel(false);
    tokio::spawn(async move {
        let _ = ConnectProxy::serve(proxy_listener, state, rx).await;
    });

    let mut tcp = TcpStream::connect(proxy_addr).await?;
    tcp.write_all(b"CONNECT chatgpt.com:443 HTTP/1.1\r\nHost: chatgpt.com:443\r\n\r\n")
        .await?;
    let mut resp_buf = [0_u8; 128];
    let n = tcp.read(&mut resp_buf).await?;
    assert!(
        std::str::from_utf8(&resp_buf[..n])?.starts_with("HTTP/1.1 200 Connection Established")
    );

    let tls = TlsConnector::from(client_trust_proxy)
        .connect(ServerName::try_from("chatgpt.com".to_owned())?, tcp)
        .await?;
    assert_eq!(tls.get_ref().1.alpn_protocol(), Some(b"h2".as_slice()));

    let (mut sender, conn) =
        hyper::client::conn::http2::handshake(TokioExecutor::new(), TokioIo::new(tls)).await?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let req = Request::builder()
        .method(Method::GET)
        .uri("https://chatgpt.com/backend-api/codex/ping")
        .version(Version::HTTP_2)
        .header("te", "trailers")
        .body(Empty::<Bytes>::new())?;
    let resp = sender.send_request(req).await?;
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await?.to_bytes();
    assert_eq!(&body[..], br#"{"ok":true}"#);

    assert_eq!(
        seen_te.lock().ok().and_then(|g| g.clone()).as_deref(),
        Some("trailers")
    );
    assert_eq!(
        seen_authority
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .as_deref(),
        Some("chatgpt.com")
    );

    let _ = tx.send(true);
    Ok(())
}

#[test]
fn normalizes_accept_encoding_for_mitm_requests() {
    let mut src = HeaderMap::new();
    src.insert(
        header::ACCEPT_ENCODING,
        http::HeaderValue::from_static("gzip, deflate, br, zstd"),
    );
    let mut dst = HeaderMap::new();
    copy_filtered_request_headers(&src, &mut dst, true, "api.anthropic.com", 443);
    assert_eq!(
        dst.get(header::ACCEPT_ENCODING)
            .and_then(|v| v.to_str().ok()),
        Some("gzip")
    );

    let mut br_only = HeaderMap::new();
    br_only.insert(
        header::ACCEPT_ENCODING,
        http::HeaderValue::from_static("br, zstd"),
    );
    let mut dst_br = HeaderMap::new();
    copy_filtered_request_headers(&br_only, &mut dst_br, false, "api.anthropic.com", 443);
    assert!(dst_br.get(header::ACCEPT_ENCODING).is_none());
}
