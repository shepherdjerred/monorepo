pub use crate::attribution::{ProxyCallerIdentity, extract_caller_identity_from_proxy_auth};
use crate::catalog::ModelCatalog;
use crate::lifecycle::Lifecycle;
use crate::tls::{CertAuthority, strip_port};
use crate::types::{GatewayError, GatewayStore, TelemetrySink};
use bytes::Bytes;
use http::{HeaderMap, Request, Response, StatusCode, header};
use http_body_util::{BodyExt, Empty, Full, combinators::BoxBody};
use http_proxy::handle_http_request;
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as AutoServerBuilder;
pub use interception::Passthroughs;
use protocol::{PrefixedStream, read_connect_head};
use recording::Recording;
use rustls::RootCertStore;
use rustls::pki_types::ServerName;
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_rustls::{TlsAcceptor, TlsConnector};
use ws_proxy::{handle_websocket_upgrade, is_websocket_upgrade};

mod capture;
mod headers;
mod http_proxy;
mod interception;
mod protocol;
mod recording;
mod ws_proxy;
mod ws_turn;

/// Decoded bytes kept of one body.
const DEFAULT_MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;

/// Shared runtime state for [`ConnectProxy`].
pub struct ConnectProxyState {
    pub cert_authority: Arc<CertAuthority>,
    pub telemetry: Arc<dyn TelemetrySink>,
    pub store: Arc<dyn GatewayStore>,
    pub upstream_overrides: HashMap<String, SocketAddr>,
    pub upstream_client_config: Arc<rustls::ClientConfig>,
    pub catalog: Option<Arc<ModelCatalog>>,
    pub max_capture_bytes: usize,
    pub lifecycle: Lifecycle,
    passthroughs: Passthroughs,
    recording: Recording,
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
            lifecycle: Lifecycle::default(),
            passthroughs: Passthroughs::default(),
            recording: Recording::default(),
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

    /// Let operators pass a subscription host on without decrypting it.
    #[must_use]
    pub fn with_passthroughs(mut self, passthroughs: Passthroughs) -> Self {
        self.passthroughs = passthroughs;
        self
    }

    /// Attach a [`ModelCatalog`] for shadow cost computation on captured subscription turns.
    #[must_use]
    pub fn with_catalog(mut self, catalog: Arc<ModelCatalog>) -> Self {
        self.catalog = Some(catalog);
        self
    }

    /// Have the process wait for this proxy's work too before it exits.
    #[must_use]
    pub fn with_lifecycle(mut self, lifecycle: Lifecycle) -> Self {
        self.lifecycle = lifecycle;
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

    if !interception::intercepts(&state, &req.bare_host, &req.caller_identity.host).await {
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

    let lifecycle = state.lifecycle.clone();
    let ctx = Arc::new(InterceptContext {
        state,
        bare_host: req.bare_host,
        port: req.port,
        caller_identity: req.caller_identity,
        client_alpn,
    });

    let service = service_fn(move |http_req: Request<Incoming>| {
        let ctx_clone = Arc::clone(&ctx);
        async move { Ok::<_, Infallible>(proxy_intercepted_request(http_req, ctx_clone).await) }
    });

    // Not before here: handshakes and blind tunnels have nothing to record.
    let server = AutoServerBuilder::new(TokioExecutor::new());
    lifecycle
        .serve(server.serve_connection_with_upgrades(TokioIo::new(client_tls), service))
        .await
        .map_err(|err| GatewayError::Upstream(format!("client HTTP connection error: {err}")))?;

    Ok(())
}

pub(super) struct InterceptContext {
    pub(super) state: Arc<ConnectProxyState>,
    pub(super) bare_host: String,
    pub(super) port: u16,
    pub(super) caller_identity: ProxyCallerIdentity,
    pub(super) client_alpn: Option<Vec<u8>>,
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

pub(super) async fn connect_upstream_tls(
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

pub(super) type ProxyResponse = Response<BoxBody<Bytes, hyper::Error>>;

pub(super) fn error_response(status: StatusCode, msg: &str) -> ProxyResponse {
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

pub(super) fn header_map_to_hashmap(headers: &HeaderMap) -> HashMap<String, String> {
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

#[cfg(test)]
mod capture_tests;
#[cfg(test)]
mod interception_tests;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod ws_turn_tests;
