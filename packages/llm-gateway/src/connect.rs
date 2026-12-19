use crate::catalog::ModelCatalog;
use crate::parsers::{
    HttpExchange, ParsedExchange, WsDirection, WsExchange, WsFrame, parse_http_exchange,
    parse_ws_exchange, price_captured_turn,
};
use crate::tls::{CertAuthority, is_intercepted_host, strip_port};
use crate::types::{
    CapturedTurn, GatewayError, GatewayStore, QuotaSnapshot, SpendEventRecord, TelemetrySink,
};
use base64::Engine as _;
use bytes::Bytes;
use chrono::{DateTime, Utc};
use futures_util::{SinkExt, StreamExt};
use http::{HeaderMap, Method, Request, Response, StatusCode, Version, header};
use http_body_util::{BodyExt, Empty, Full, combinators::BoxBody};
use hyper::body::{Body, Frame, Incoming, SizeHint};
use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as AutoServerBuilder;
use rustls::RootCertStore;
use rustls::pki_types::ServerName;
use std::collections::HashMap;
use std::convert::Infallible;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_rustls::{TlsAcceptor, TlsConnector};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::Role;
use uuid::Uuid;

const DEFAULT_MAX_CAPTURE_BYTES: usize = 4 * 1024 * 1024;
const MAX_CONNECT_HEAD_BYTES: usize = 16 * 1024;

/// Shared runtime state for [`ConnectProxy`].
pub struct ConnectProxyState {
    pub cert_authority: Arc<CertAuthority>,
    pub telemetry: Arc<dyn TelemetrySink>,
    pub store: Arc<dyn GatewayStore>,
    pub upstream_overrides: HashMap<String, SocketAddr>,
    pub upstream_client_config: Arc<rustls::ClientConfig>,
    pub catalog: Option<Arc<ModelCatalog>>,
    pub max_capture_bytes: usize,
}

impl ConnectProxyState {
    /// Create proxy state with `webpki-roots` upstream TLS verification.
    pub fn new(
        cert_authority: Arc<CertAuthority>,
        telemetry: Arc<dyn TelemetrySink>,
        store: Arc<dyn GatewayStore>,
    ) -> Result<Self, GatewayError> {
        let upstream_client_config = default_upstream_client_config()?;
        Ok(Self {
            cert_authority,
            telemetry,
            store,
            upstream_overrides: HashMap::new(),
            upstream_client_config,
            catalog: None,
            max_capture_bytes: DEFAULT_MAX_CAPTURE_BYTES,
        })
    }

    /// Override upstream TCP destinations (normalized by lowercase hostname) for offline tests.
    #[must_use]
    pub fn with_upstream_overrides(mut self, overrides: HashMap<String, SocketAddr>) -> Self {
        self.upstream_overrides = overrides
            .into_iter()
            .map(|(k, v)| (strip_port(&k).to_ascii_lowercase(), v))
            .collect();
        self
    }

    /// Replace the upstream `rustls::ClientConfig` (e.g. to trust a test CA).
    #[must_use]
    pub fn with_upstream_client_config(mut self, cfg: Arc<rustls::ClientConfig>) -> Self {
        self.upstream_client_config = cfg;
        self
    }

    /// Attach a [`ModelCatalog`] for shadow cost computation on captured subscription turns.
    #[must_use]
    pub fn with_catalog(mut self, catalog: Arc<ModelCatalog>) -> Self {
        self.catalog = Some(catalog);
        self
    }
}

/// Build the default upstream `rustls::ClientConfig` backed by `webpki-roots` and `aws-lc-rs`.
pub fn default_upstream_client_config() -> Result<Arc<rustls::ClientConfig>, GatewayError> {
    let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let mut cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|err| GatewayError::Tls(format!("upstream TLS versions failed: {err}")))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(Arc::new(cfg))
}

/// Transparent HTTP `CONNECT` MITM proxy for subscription CLI traffic.
pub struct ConnectProxy;

impl ConnectProxy {
    /// Serve HTTP `CONNECT` proxy connections until `shutdown` signals `true`.
    pub async fn serve(
        listener: TcpListener,
        state: Arc<ConnectProxyState>,
        mut shutdown: watch::Receiver<bool>,
    ) -> Result<(), GatewayError> {
        loop {
            if *shutdown.borrow() {
                break;
            }
            tokio::select! {
                res = shutdown.changed() => {
                    if res.is_err() || *shutdown.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _peer)) => {
                            let st = Arc::clone(&state);
                            tokio::spawn(async move {
                                if let Err(err) = handle_client_connection(stream, st).await {
                                    tracing::debug!(error = %err, "connect proxy connection closed with error");
                                }
                            });
                        }
                        Err(err) => {
                            tracing::warn!(error = %err, "connect proxy accept error");
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

struct ConnectRequest {
    bare_host: String,
    port: u16,
    caller_host: String,
}

struct PrefixedStream {
    prefix: Bytes,
    cursor: usize,
    inner: TcpStream,
}

impl AsyncRead for PrefixedStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.cursor < self.prefix.len() {
            let remaining = &self.prefix[self.cursor..];
            let to_copy = remaining.len().min(buf.remaining());
            buf.put_slice(&remaining[..to_copy]);
            self.cursor += to_copy;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for PrefixedStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

async fn handle_client_connection(
    mut stream: TcpStream,
    state: Arc<ConnectProxyState>,
) -> Result<(), GatewayError> {
    let (req, leftover) = read_connect_head(&mut stream).await?;
    stream
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await
        .map_err(|err| GatewayError::Upstream(format!("failed to write 200 Established: {err}")))?;
    stream
        .flush()
        .await
        .map_err(|err| GatewayError::Upstream(format!("failed to flush 200 Established: {err}")))?;

    let mut client_stream = PrefixedStream {
        prefix: leftover,
        cursor: 0,
        inner: stream,
    };

    if !is_intercepted_host(&req.bare_host) {
        tracing::info!(host = %req.bare_host, caller = %req.caller_host, "blind CONNECT tunnel");
        let mut upstream = connect_upstream_tcp(&state, &req.bare_host, req.port).await?;
        let _ = tokio::io::copy_bidirectional(&mut client_stream, &mut upstream).await;
        return Ok(());
    }

    let server_config = state
        .cert_authority
        .server_config_for_host(&req.bare_host)
        .await?;
    let acceptor = TlsAcceptor::from(server_config);
    let client_tls = acceptor
        .accept(client_stream)
        .await
        .map_err(|err| GatewayError::Tls(format!("client TLS accept failed: {err}")))?;

    let client_alpn = client_tls
        .get_ref()
        .1
        .alpn_protocol()
        .map(|proto| proto.to_vec());

    let ctx = Arc::new(InterceptContext {
        state,
        bare_host: req.bare_host,
        port: req.port,
        caller_host: req.caller_host,
        client_alpn,
    });

    let service = service_fn(move |http_req: Request<Incoming>| {
        let ctx_clone = Arc::clone(&ctx);
        async move { Ok::<_, Infallible>(proxy_intercepted_request(http_req, ctx_clone).await) }
    });

    AutoServerBuilder::new(TokioExecutor::new())
        .serve_connection_with_upgrades(TokioIo::new(client_tls), service)
        .await
        .map_err(|err| GatewayError::Upstream(format!("client HTTP connection error: {err}")))?;

    Ok(())
}

async fn read_connect_head(
    stream: &mut TcpStream,
) -> Result<(ConnectRequest, Bytes), GatewayError> {
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0_u8; 1024];

    let header_end = loop {
        if let Some(pos) = find_double_crlf(&buf) {
            break pos;
        }
        if buf.len() >= MAX_CONNECT_HEAD_BYTES {
            return Err(GatewayError::BadRequest(
                "CONNECT request header too large".to_owned(),
            ));
        }
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|err| GatewayError::BadRequest(format!("CONNECT read failed: {err}")))?;
        if n == 0 {
            return Err(GatewayError::BadRequest(
                "EOF before CONNECT headers completed".to_owned(),
            ));
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let head_bytes = &buf[..header_end];
    let leftover = Bytes::copy_from_slice(&buf[header_end..]);
    let head_str = std::str::from_utf8(head_bytes)
        .map_err(|_| GatewayError::BadRequest("non-UTF8 CONNECT header".to_owned()))?;

    let mut lines = head_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| GatewayError::BadRequest("empty CONNECT request".to_owned()))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let authority = parts.next().unwrap_or("");
    let _version = parts.next().unwrap_or("");

    if !method.eq_ignore_ascii_case("CONNECT") || authority.is_empty() {
        return Err(GatewayError::BadRequest(format!(
            "expected CONNECT request, got '{request_line}'"
        )));
    }

    let (bare_host, port) = parse_authority(authority)?;

    let mut gateway_host: Option<String> = None;
    let mut proxy_auth_host: Option<String> = None;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((name, val)) = line.split_once(':') {
            let trimmed_name = name.trim();
            let trimmed_val = val.trim();
            if trimmed_name.eq_ignore_ascii_case("x-gateway-host") && !trimmed_val.is_empty() {
                gateway_host = Some(trimmed_val.to_owned());
            } else if trimmed_name.eq_ignore_ascii_case("proxy-authorization")
                && let Some(tag) = extract_caller_from_proxy_auth(trimmed_val)
            {
                proxy_auth_host = Some(tag);
            }
        }
    }

    let caller_host = gateway_host
        .or(proxy_auth_host)
        .unwrap_or_else(|| "unknown".to_owned());

    Ok((
        ConnectRequest {
            bare_host,
            port,
            caller_host,
        },
        leftover,
    ))
}

fn find_double_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

fn parse_authority(authority: &str) -> Result<(String, u16), GatewayError> {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let host = rest[..end].to_ascii_lowercase();
            let after = &rest[end + 1..];
            let port = if let Some(p) = after.strip_prefix(':') {
                p.parse::<u16>()
                    .map_err(|_| GatewayError::BadRequest(format!("invalid port in {authority}")))?
            } else {
                443
            };
            return Ok((host, port));
        }
        return Err(GatewayError::BadRequest(format!(
            "invalid bracketed authority: {authority}"
        )));
    }

    if let Some((h, p)) = trimmed.rsplit_once(':') {
        let port = p
            .parse::<u16>()
            .map_err(|_| GatewayError::BadRequest(format!("invalid port in {authority}")))?;
        Ok((h.to_ascii_lowercase(), port))
    } else {
        Ok((trimmed.to_ascii_lowercase(), 443))
    }
}

fn extract_caller_from_proxy_auth(header_val: &str) -> Option<String> {
    let mut parts = header_val.splitn(2, ' ');
    let scheme = parts.next()?.trim();
    let creds = parts.next()?.trim();
    if scheme.eq_ignore_ascii_case("basic") {
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(creds)
            .ok()?;
        let text = String::from_utf8(decoded).ok()?;
        let user = text.split(':').next()?.trim();
        if !user.is_empty() {
            return Some(user.to_owned());
        }
    }
    None
}

struct InterceptContext {
    state: Arc<ConnectProxyState>,
    bare_host: String,
    port: u16,
    caller_host: String,
    client_alpn: Option<Vec<u8>>,
}

async fn connect_upstream_tcp(
    state: &ConnectProxyState,
    bare_host: &str,
    port: u16,
) -> Result<TcpStream, GatewayError> {
    if let Some(addr) = state.upstream_overrides.get(bare_host) {
        TcpStream::connect(addr).await.map_err(|err| {
            GatewayError::Upstream(format!("failed to connect override {addr}: {err}"))
        })
    } else {
        TcpStream::connect((bare_host, port)).await.map_err(|err| {
            GatewayError::Upstream(format!("failed to connect {bare_host}:{port}: {err}"))
        })
    }
}

async fn connect_upstream_tls(
    state: &ConnectProxyState,
    bare_host: &str,
    port: u16,
    alpn: Vec<Vec<u8>>,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, GatewayError> {
    let tcp = connect_upstream_tcp(state, bare_host, port).await?;
    let mut cfg = (*state.upstream_client_config).clone();
    cfg.alpn_protocols = alpn;
    let connector = TlsConnector::from(Arc::new(cfg));
    let server_name = ServerName::try_from(bare_host.to_owned())
        .map_err(|err| GatewayError::Tls(format!("invalid upstream SNI '{bare_host}': {err}")))?;
    connector
        .connect(server_name, tcp)
        .await
        .map_err(|err| GatewayError::Tls(format!("upstream TLS handshake failed: {err}")))
}

type ProxyResponse = Response<BoxBody<Bytes, hyper::Error>>;

fn error_response(status: StatusCode, msg: &str) -> ProxyResponse {
    let body = Full::new(Bytes::from(msg.to_owned()))
        .map_err(|never| match never {})
        .boxed();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .body(body)
        .unwrap_or_else(|_| {
            Response::new(
                Empty::<Bytes>::new()
                    .map_err(|never| match never {})
                    .boxed(),
            )
        })
}

async fn proxy_intercepted_request(
    req: Request<Incoming>,
    ctx: Arc<InterceptContext>,
) -> ProxyResponse {
    if is_websocket_upgrade(&req) {
        return handle_websocket_upgrade(req, ctx).await;
    }
    handle_http_request(req, ctx).await
}

fn is_websocket_upgrade(req: &Request<Incoming>) -> bool {
    if req.method() != Method::GET {
        return false;
    }
    let has_conn_upgrade = req
        .headers()
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|v| {
            v.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("upgrade"))
        });
    let has_ws_upgrade = req
        .headers()
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("websocket"));
    has_conn_upgrade && has_ws_upgrade
}

async fn handle_websocket_upgrade(
    mut req: Request<Incoming>,
    ctx: Arc<InterceptContext>,
) -> ProxyResponse {
    let started_at = Utc::now();
    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    let handshake_headers = header_map_to_hashmap(req.headers());

    let upstream_tls = match connect_upstream_tls(
        &ctx.state,
        &ctx.bare_host,
        ctx.port,
        vec![b"http/1.1".to_vec()],
    )
    .await
    {
        Ok(s) => s,
        Err(err) => return error_response(StatusCode::BAD_GATEWAY, &err.to_string()),
    };

    let (mut sender, conn) =
        match hyper::client::conn::http1::handshake(TokioIo::new(upstream_tls)).await {
            Ok(pair) => pair,
            Err(err) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream WS handshake failed: {err}"),
                );
            }
        };
    tokio::spawn(async move {
        if let Err(err) = conn.with_upgrades().await {
            tracing::debug!(error = %err, "upstream WS http1 conn ended");
        }
    });

    let mut up_builder = Request::builder()
        .method(req.method().clone())
        .uri(path.as_str())
        .version(Version::HTTP_11);
    for (name, val) in req.headers() {
        // Strip Sec-WebSocket-Extensions so permessage-deflate is not negotiated and text frames stay readable.
        if name
            .as_str()
            .eq_ignore_ascii_case("sec-websocket-extensions")
        {
            continue;
        }
        up_builder = up_builder.header(name, val);
    }
    let up_req = match up_builder.body(Empty::<Bytes>::new()) {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("failed to build upstream WS request: {err}"),
            );
        }
    };

    let mut up_resp = match sender.send_request(up_req).await {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("upstream WS request failed: {err}"),
            );
        }
    };

    if up_resp.status() != StatusCode::SWITCHING_PROTOCOLS {
        let status = up_resp.status();
        let headers = up_resp.headers().clone();
        let body = up_resp.into_body().boxed();
        let mut out = Response::new(body);
        *out.status_mut() = status;
        *out.headers_mut() = headers;
        return out;
    }

    let mut client_resp_builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
    for (name, val) in up_resp.headers() {
        client_resp_builder = client_resp_builder.header(name, val);
    }
    let client_resp = match client_resp_builder.body(
        Empty::<Bytes>::new()
            .map_err(|never| match never {})
            .boxed(),
    ) {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("failed to build 101 response: {err}"),
            );
        }
    };

    let client_upgrade = hyper::upgrade::on(&mut req);
    let upstream_upgrade = hyper::upgrade::on(&mut up_resp);
    let ctx_ws = Arc::clone(&ctx);

    tokio::spawn(async move {
        let Ok(client_up) = client_upgrade.await else {
            return;
        };
        let Ok(upstream_up) = upstream_upgrade.await else {
            return;
        };

        let client_ws =
            WebSocketStream::from_raw_socket(TokioIo::new(client_up), Role::Server, None).await;
        let upstream_ws =
            WebSocketStream::from_raw_socket(TokioIo::new(upstream_up), Role::Client, None).await;

        relay_websocket_frames(
            client_ws,
            upstream_ws,
            ctx_ws,
            path,
            handshake_headers,
            started_at,
        )
        .await;
    });

    client_resp
}

struct OwnedWsFrame {
    direction: WsDirection,
    text: String,
    timestamp: DateTime<Utc>,
}

async fn relay_websocket_frames<C, U>(
    mut client_ws: WebSocketStream<C>,
    mut upstream_ws: WebSocketStream<U>,
    ctx: Arc<InterceptContext>,
    path: String,
    handshake_headers: HashMap<String, String>,
    started_at: DateTime<Utc>,
) where
    C: AsyncRead + AsyncWrite + Unpin + Send,
    U: AsyncRead + AsyncWrite + Unpin + Send,
{
    let mut turn_frames: Vec<OwnedWsFrame> = Vec::new();
    let mut turn_started_at = started_at;

    loop {
        tokio::select! {
            msg_opt = client_ws.next() => {
                match msg_opt {
                    Some(Ok(msg)) => {
                        if let Message::Text(ref txt) = msg {
                            let now = Utc::now();
                            if turn_frames.is_empty() {
                                turn_started_at = now;
                            }
                            if turn_frames.len() < 256 {
                                turn_frames.push(OwnedWsFrame {
                                    direction: WsDirection::ClientToServer,
                                    text: txt.to_string(),
                                    timestamp: now,
                                });
                            }
                        }
                        let is_close = matches!(msg, Message::Close(_));
                        if upstream_ws.send(msg).await.is_err() || is_close {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            msg_opt = upstream_ws.next() => {
                match msg_opt {
                    Some(Ok(msg)) => {
                        let mut trigger_rate_limit = false;
                        let mut trigger_completed = false;
                        if let Message::Text(ref txt) = msg {
                            let now = Utc::now();
                            if let Ok(json) = serde_json::from_str::<serde_json::Value>(txt.as_str()) {
                                match json.get("type").and_then(|v| v.as_str()) {
                                    Some("codex.rate_limits" | "rate_limits.updated") => {
                                        trigger_rate_limit = true;
                                    }
                                    Some("response.completed" | "response.done") => {
                                        trigger_completed = true;
                                    }
                                    _ => {}
                                }
                            }
                            if turn_frames.len() < 256 {
                                turn_frames.push(OwnedWsFrame {
                                    direction: WsDirection::ServerToClient,
                                    text: txt.to_string(),
                                    timestamp: now,
                                });
                            }
                        }
                        let is_close = matches!(msg, Message::Close(_));
                        let send_err = client_ws.send(msg).await.is_err();

                        if trigger_completed || trigger_rate_limit {
                            let borrowed: Vec<WsFrame<'_>> = turn_frames
                                .iter()
                                .map(|f| WsFrame {
                                    direction: f.direction,
                                    text: &f.text,
                                    timestamp: f.timestamp,
                                })
                                .collect();
                            let ended_at = Utc::now();
                            let ex = WsExchange {
                                host: &ctx.bare_host,
                                path: &path,
                                handshake_headers: &handshake_headers,
                                frames: &borrowed,
                                caller_host: &ctx.caller_host,
                                started_at: turn_started_at,
                                ended_at,
                            };
                            let parsed = parse_ws_exchange(&ex);
                            emit_parsed_exchange(&ctx.state, parsed).await;
                            if trigger_completed {
                                turn_frames.clear();
                                turn_started_at = ended_at;
                            } else {
                                // Avoid re-emitting the same rate_limits frame on subsequent events.
                                turn_frames.pop();
                            }
                        }

                        if send_err || is_close {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }
    }
}

async fn handle_http_request(req: Request<Incoming>, ctx: Arc<InterceptContext>) -> ProxyResponse {
    let started_at = Utc::now();
    let method_str = req.method().as_str().to_owned();
    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    let req_headers_map = header_map_to_hashmap(req.headers());

    let alpn = match ctx.client_alpn.as_deref() {
        Some(b"h2") => vec![b"h2".to_vec(), b"http/1.1".to_vec()],
        _ => vec![b"http/1.1".to_vec()],
    };

    let upstream_tls = match connect_upstream_tls(&ctx.state, &ctx.bare_host, ctx.port, alpn).await
    {
        Ok(s) => s,
        Err(err) => return error_response(StatusCode::BAD_GATEWAY, &err.to_string()),
    };

    let negotiated_h2 = upstream_tls.get_ref().1.alpn_protocol() == Some(b"h2");

    let (parts, req_incoming) = req.into_parts();
    let req_capture = Arc::new(Mutex::new(Vec::new()));
    let req_tee = TeeBody::new(
        req_incoming,
        Arc::clone(&req_capture),
        ctx.state.max_capture_bytes,
        None,
    );

    let target_uri_str = if negotiated_h2 {
        let authority = if ctx.port == 443 {
            if ctx.bare_host.contains(':') {
                format!("[{}]", ctx.bare_host)
            } else {
                ctx.bare_host.clone()
            }
        } else if ctx.bare_host.contains(':') {
            format!("[{}]:{}", ctx.bare_host, ctx.port)
        } else {
            format!("{}:{}", ctx.bare_host, ctx.port)
        };
        let normalized_path = if path.starts_with('/') {
            path.clone()
        } else {
            format!("/{path}")
        };
        format!("https://{authority}{normalized_path}")
    } else {
        path.clone()
    };
    let target_uri: http::Uri = match target_uri_str.parse() {
        Ok(u) => u,
        Err(err) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                &format!("invalid request URI '{target_uri_str}': {err}"),
            );
        }
    };

    let mut out_req = Request::new(req_tee);
    *out_req.method_mut() = parts.method;
    *out_req.uri_mut() = target_uri;
    *out_req.version_mut() = if negotiated_h2 {
        Version::HTTP_2
    } else {
        Version::HTTP_11
    };

    copy_filtered_request_headers(
        &parts.headers,
        out_req.headers_mut(),
        negotiated_h2,
        &ctx.bare_host,
        ctx.port,
    );

    let upstream_resp = if negotiated_h2 {
        match hyper::client::conn::http2::handshake(
            TokioExecutor::new(),
            TokioIo::new(upstream_tls),
        )
        .await
        {
            Ok((mut sender, conn)) => {
                tokio::spawn(async move {
                    if let Err(err) = conn.await {
                        tracing::debug!(error = %err, "upstream h2 conn ended");
                    }
                });
                sender.send_request(out_req).await
            }
            Err(err) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream h2 handshake failed: {err}"),
                );
            }
        }
    } else {
        match hyper::client::conn::http1::handshake(TokioIo::new(upstream_tls)).await {
            Ok((mut sender, conn)) => {
                tokio::spawn(async move {
                    if let Err(err) = conn.await {
                        tracing::debug!(error = %err, "upstream h1 conn ended");
                    }
                });
                sender.send_request(out_req).await
            }
            Err(err) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream h1 handshake failed: {err}"),
                );
            }
        }
    };

    let resp = match upstream_resp {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("upstream request failed: {err}"),
            );
        }
    };

    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let resp_headers_map = header_map_to_hashmap(&resp_headers);

    let resp_capture = Arc::new(Mutex::new(Vec::new()));
    let ctx_done = Arc::clone(&ctx);
    let req_capture_done = Arc::clone(&req_capture);

    let on_complete: CompletionFn = Box::new(move |resp_bytes: Vec<u8>| {
        let ended_at = Utc::now();
        let req_bytes = req_capture_done
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();

        tokio::spawn(async move {
            let parsed = {
                let ex = HttpExchange {
                    host: &ctx_done.bare_host,
                    method: &method_str,
                    path: &path,
                    status_code: status.as_u16(),
                    request_headers: &req_headers_map,
                    response_headers: &resp_headers_map,
                    request_body: &req_bytes,
                    response_body: &resp_bytes,
                    caller_host: &ctx_done.caller_host,
                    started_at,
                    ended_at,
                };
                parse_http_exchange(&ex)
            };
            emit_parsed_exchange(&ctx_done.state, parsed).await;
        });
    });

    let resp_tee = TeeBody::new(
        resp.into_body(),
        resp_capture,
        ctx.state.max_capture_bytes,
        Some(on_complete),
    );

    let mut client_resp = Response::new(resp_tee.boxed());
    *client_resp.status_mut() = status;
    let client_h2 = ctx.client_alpn.as_deref() == Some(b"h2");
    copy_filtered_response_headers(&resp_headers, client_resp.headers_mut(), client_h2);
    client_resp
}

fn copy_filtered_request_headers(
    src: &HeaderMap,
    dst: &mut HeaderMap,
    is_h2: bool,
    bare_host: &str,
    port: u16,
) {
    let mut has_host = false;
    let mut client_accepts_gzip = false;
    for (name, val) in src {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "proxy-connection" || lower == "proxy-authorization" {
            continue;
        }
        if lower == "accept-encoding" {
            if val
                .to_str()
                .ok()
                .is_some_and(|v| v.to_ascii_lowercase().contains("gzip"))
            {
                client_accepts_gzip = true;
            }
            continue;
        }
        if is_h2 {
            if lower == "te" {
                let is_trailers = val
                    .to_str()
                    .ok()
                    .is_some_and(|v| v.trim().eq_ignore_ascii_case("trailers"));
                if !is_trailers {
                    continue;
                }
            } else if matches!(
                lower.as_str(),
                "connection" | "keep-alive" | "transfer-encoding" | "trailer" | "upgrade" | "host"
            ) {
                continue;
            }
        }
        if lower == "host" {
            has_host = true;
        }
        dst.append(name.clone(), val.clone());
    }
    if client_accepts_gzip {
        dst.insert(
            header::ACCEPT_ENCODING,
            http::HeaderValue::from_static("gzip"),
        );
    }
    if !is_h2
        && !has_host
        && let Ok(host_val) = if port == 443 {
            http::HeaderValue::from_str(bare_host)
        } else {
            http::HeaderValue::from_str(&format!("{bare_host}:{port}"))
        }
    {
        dst.insert(header::HOST, host_val);
    }
}

fn copy_filtered_response_headers(src: &HeaderMap, dst: &mut HeaderMap, client_h2: bool) {
    for (name, val) in src {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection" | "keep-alive" | "transfer-encoding" | "proxy-connection"
        ) {
            continue;
        }
        if client_h2 && lower == "upgrade" {
            continue;
        }
        dst.append(name.clone(), val.clone());
    }
}

fn header_map_to_hashmap(headers: &HeaderMap) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (name, val) in headers {
        if let Ok(s) = val.to_str() {
            let key = name.as_str().to_ascii_lowercase();
            out.entry(key)
                .and_modify(|existing: &mut String| {
                    existing.push(',');
                    existing.push_str(s);
                })
                .or_insert_with(|| s.to_owned());
        }
    }
    out
}

async fn emit_parsed_exchange(state: &ConnectProxyState, mut parsed: ParsedExchange) {
    if let Some(mut turn) = parsed.turn.take() {
        if turn.catalog_cost_usd.is_none()
            && let Some(catalog) = &state.catalog
        {
            turn.catalog_cost_usd = price_captured_turn(catalog, &turn);
        }
        let spend_event = spend_event_from_turn(&turn);
        state.telemetry.record_turn(turn).await;
        if let Err(err) = state.store.record_spend(spend_event).await {
            tracing::warn!(error = %err, "failed to record proxy spend event");
        }
    }

    for quota in parsed.quotas {
        emit_quota_snapshot(state, quota).await;
    }
}

async fn emit_quota_snapshot(state: &ConnectProxyState, snapshot: QuotaSnapshot) {
    state.telemetry.record_quota(snapshot.clone()).await;
    if let Err(err) = state.store.upsert_quota_snapshot(snapshot).await {
        tracing::warn!(error = %err, "failed to persist proxy quota snapshot");
    }
}

fn spend_event_from_turn(turn: &CapturedTurn) -> SpendEventRecord {
    let cost_usd = turn
        .usage
        .provider_reported_cost_usd
        .or(turn.catalog_cost_usd)
        .unwrap_or(0.0);
    SpendEventRecord {
        id: Uuid::new_v4(),
        virtual_key_id: turn.caller.virtual_key_id,
        caller: turn.caller.caller.clone(),
        host: turn.caller.host.clone(),
        billing_mode: turn.billing_mode,
        provider: turn.provider,
        model: turn.model.clone(),
        usage: turn.usage.clone(),
        cost_usd,
        status_code: turn.status_code,
        duration_ms: turn.duration_ms,
        created_at: turn.ended_at,
    }
}

type CompletionFn = Box<dyn FnOnce(Vec<u8>) + Send + Sync>;

struct TeeBody {
    inner: Incoming,
    buffer: Arc<Mutex<Vec<u8>>>,
    max_bytes: usize,
    on_complete: Option<CompletionFn>,
}

impl TeeBody {
    fn new(
        inner: Incoming,
        buffer: Arc<Mutex<Vec<u8>>>,
        max_bytes: usize,
        on_complete: Option<CompletionFn>,
    ) -> Self {
        Self {
            inner,
            buffer,
            max_bytes,
            on_complete,
        }
    }

    fn finish(&mut self) {
        if let Some(cb) = self.on_complete.take() {
            let captured = self
                .buffer
                .lock()
                .map(|mut g| std::mem::take(&mut *g))
                .unwrap_or_default();
            cb(captured);
        }
    }
}

impl Body for TeeBody {
    type Data = Bytes;
    type Error = hyper::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let res = Pin::new(&mut self.inner).poll_frame(cx);
        match &res {
            Poll::Ready(Some(Ok(frame))) => {
                if let Some(data) = frame.data_ref()
                    && let Ok(mut guard) = self.buffer.lock()
                {
                    let remaining = self.max_bytes.saturating_sub(guard.len());
                    if remaining > 0 {
                        let take = data.len().min(remaining);
                        guard.extend_from_slice(&data[..take]);
                    }
                }
            }
            Poll::Ready(None) | Poll::Ready(Some(Err(_))) => {
                self.finish();
            }
            Poll::Pending => {}
        }
        res
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

impl Drop for TeeBody {
    fn drop(&mut self) {
        self.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tls::INTERCEPTED_HOSTS;
    use crate::types::{
        BudgetPeriod, BudgetPolicy, CreateVirtualKeyInput, KillSwitch, KillSwitchScope, ModelAlias,
        Provider, ProviderPriority, SpendSummaryRow, TraceArchiveRow, TraceQuery, VirtualKeyRecord,
    };
    use async_trait::async_trait;
    use rcgen::{CertificateParams, DnType, KeyPair};
    use rustls::pki_types::PrivatePkcs8KeyDer;
    use tokio::sync::Mutex as AsyncMutex;
    use tokio_tungstenite::client_async_tls_with_config;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    #[derive(Default)]
    struct MockSinkAndStore {
        turns: AsyncMutex<Vec<CapturedTurn>>,
        quotas: AsyncMutex<Vec<QuotaSnapshot>>,
        spends: AsyncMutex<Vec<SpendEventRecord>>,
    }

    #[async_trait]
    impl TelemetrySink for MockSinkAndStore {
        async fn record_turn(&self, turn: CapturedTurn) {
            self.turns.lock().await.push(turn);
        }
        async fn record_quota(&self, snapshot: QuotaSnapshot) {
            self.quotas.lock().await.push(snapshot);
        }
        async fn record_budget_rejected(&self, _caller: &str, _provider: Provider, _reason: &str) {}
    }

    #[async_trait]
    impl GatewayStore for MockSinkAndStore {
        async fn health_check(&self) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn find_virtual_key_by_hash(
            &self,
            _key_hash: &str,
        ) -> Result<Option<VirtualKeyRecord>, GatewayError> {
            Ok(None)
        }
        async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
            Ok(Vec::new())
        }
        async fn create_virtual_key(
            &self,
            _input: CreateVirtualKeyInput,
            _key_prefix: String,
            _key_hash: String,
        ) -> Result<VirtualKeyRecord, GatewayError> {
            Err(GatewayError::Internal("unused".to_owned()))
        }
        async fn set_virtual_key_enabled(
            &self,
            _id: Uuid,
            _enabled: bool,
        ) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn list_budgets(
            &self,
            _key_id: Option<Uuid>,
        ) -> Result<Vec<BudgetPolicy>, GatewayError> {
            Ok(Vec::new())
        }
        async fn upsert_budget(
            &self,
            _key_id: Uuid,
            _period: BudgetPeriod,
            _soft_limit_usd: Option<f64>,
            _hard_limit_usd: f64,
        ) -> Result<BudgetPolicy, GatewayError> {
            Err(GatewayError::Internal("unused".to_owned()))
        }
        async fn spend_since(
            &self,
            _key_id: Uuid,
            _since: DateTime<Utc>,
        ) -> Result<f64, GatewayError> {
            Ok(0.0)
        }
        async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError> {
            self.spends.lock().await.push(event);
            Ok(())
        }
        async fn summarize_spend(
            &self,
            _since: DateTime<Utc>,
        ) -> Result<Vec<SpendSummaryRow>, GatewayError> {
            Ok(Vec::new())
        }
        async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
            Ok(Vec::new())
        }
        async fn upsert_alias(&self, alias: ModelAlias) -> Result<ModelAlias, GatewayError> {
            Ok(alias)
        }
        async fn delete_alias(&self, _alias: &str) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn list_kill_switches(&self) -> Result<Vec<KillSwitch>, GatewayError> {
            Ok(Vec::new())
        }
        async fn upsert_kill_switch(
            &self,
            _scope: KillSwitchScope,
            _target: String,
            _reason: String,
            _active: bool,
        ) -> Result<KillSwitch, GatewayError> {
            Err(GatewayError::Internal("unused".to_owned()))
        }
        async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError> {
            let _ = snapshot;
            Ok(())
        }
        async fn list_quotas(&self) -> Result<Vec<QuotaSnapshot>, GatewayError> {
            Ok(Vec::new())
        }
        async fn list_priorities(&self) -> Result<Vec<ProviderPriority>, GatewayError> {
            Ok(Vec::new())
        }
        async fn set_priority(
            &self,
            _provider: Provider,
            _priority: i32,
        ) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn record_trace_archive(&self, _row: TraceArchiveRow) -> Result<(), GatewayError> {
            Ok(())
        }
        async fn query_traces(
            &self,
            _query: TraceQuery,
        ) -> Result<Vec<TraceArchiveRow>, GatewayError> {
            Ok(Vec::new())
        }
    }

    fn build_mock_upstream_tls(
        host: &str,
    ) -> Result<(Arc<rustls::ServerConfig>, Arc<rustls::ClientConfig>), Box<dyn std::error::Error>>
    {
        let key = KeyPair::generate()?;
        let mut params = CertificateParams::new(vec![host.to_owned()])?;
        params.distinguished_name.push(DnType::CommonName, host);
        let cert = params.self_signed(&key)?;
        let cert_der = cert.der().clone();
        let key_der =
            rustls::pki_types::PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der()));

        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut server_cfg = rustls::ServerConfig::builder_with_provider(Arc::clone(&provider))
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(vec![cert_der.clone()], key_der)?;
        server_cfg.alpn_protocols = vec![b"http/1.1".to_vec()];

        let mut roots = RootCertStore::empty();
        roots.add(cert_der)?;
        let client_cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth();

        Ok((Arc::new(server_cfg), Arc::new(client_cfg)))
    }

    fn client_config_trusting_ca(
        ca: &CertAuthority,
    ) -> Result<Arc<rustls::ClientConfig>, Box<dyn std::error::Error>> {
        let mut roots = RootCertStore::empty();
        roots.add(ca.ca_cert_der().clone())?;
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth();
        cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(Arc::new(cfg))
    }

    #[tokio::test]
    async fn blind_tunnels_non_intercepted_host_without_mitm()
    -> Result<(), Box<dyn std::error::Error>> {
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
    async fn intercepts_claude_sse_through_connect_proxy() -> Result<(), Box<dyn std::error::Error>>
    {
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
    async fn intercepts_codex_websocket_through_connect_proxy()
    -> Result<(), Box<dyn std::error::Error>> {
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
}
