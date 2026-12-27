//! Which tunnels are decrypted, and what is recorded for Grok Build.

use super::test_support::*;
use super::*;
use crate::db::MemoryStore;
use crate::tls::INTERCEPTED_HOSTS;
use crate::types::passthrough::{ConnectPassthrough, PassthroughStore, UnrecordedReason};
use crate::types::{BillingMode, CostBasis, Provider};
use async_trait::async_trait;
use http_body_util::StreamBody;
use hyper::body::Frame;
use std::sync::atomic::{AtomicBool, Ordering};

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;
type ByteBody = BoxBody<Bytes, hyper::Error>;

const HOST: &str = "api2.cursor.sh";

struct Session {
    proxy: std::net::SocketAddr,
    mock: Arc<MockSinkAndStore>,
    gateway_ca: Arc<CertAuthority>,
    upstream_ca: Arc<CertAuthority>,
    stop: watch::Sender<bool>,
}

/// Run the proxy before an HTTP/2 upstream that sends each request frame back, trailers included.
async fn start(ca_hosts: &[&str], passthroughs: Arc<dyn PassthroughStore>) -> TestResult<Session> {
    let (_, _, upstream_ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
    let acceptor = TlsAcceptor::from(upstream_ca.server_config_for_host(HOST).await?);
    let upstream = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream.local_addr()?;
    tokio::spawn(async move {
        while let Ok((tcp, _)) = upstream.accept().await {
            let Ok(tls) = acceptor.accept(tcp).await else {
                continue;
            };
            let echo = service_fn(|request: Request<Incoming>| async move {
                Ok::<_, Infallible>(Response::new(request.into_body()))
            });
            tokio::spawn(
                hyper::server::conn::http2::Builder::new(TokioExecutor::new())
                    .serve_connection(TokioIo::new(tls), echo),
            );
        }
    });

    let (_, _, gateway_ca) = CertAuthority::generate_ephemeral_ca(ca_hosts)?;
    let gateway_ca = Arc::new(gateway_ca);
    let mock = Arc::new(MockSinkAndStore::default());
    let state = ConnectProxyState::new(gateway_ca.clone(), mock.clone(), mock.clone())?
        .with_upstream_overrides(HashMap::from([(HOST.to_owned(), upstream_addr)]))
        .with_upstream_client_config(client_config_trusting_ca(&upstream_ca)?)
        .with_passthroughs(Passthroughs::load(passthroughs).await?);
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let proxy = listener.local_addr()?;
    let (stop, stopped) = watch::channel(false);
    tokio::spawn(ConnectProxy::serve(listener, Arc::new(state), stopped));
    Ok(Session {
        proxy,
        mock,
        gateway_ca,
        upstream_ca: Arc::new(upstream_ca),
        stop,
    })
}

impl Session {
    /// Send one streaming call as a client that trusts only `ca`, and return its body and trailers.
    async fn call(&self, ca: &CertAuthority, content_type: &str) -> TestResult<(Bytes, bool)> {
        let mut tcp = TcpStream::connect(self.proxy).await?;
        tcp.write_all(
            format!("CONNECT {HOST}:443 HTTP/1.1\r\nX-Gateway-Host: mac\r\n\r\n").as_bytes(),
        )
        .await?;
        let mut head = [0_u8; 128];
        let read = tcp.read(&mut head).await?;
        assert!(head[..read].starts_with(b"HTTP/1.1 200"));
        let mut config = (*client_config_trusting_ca(ca)?).clone();
        config.alpn_protocols = vec![b"h2".to_vec()];
        let tls = TlsConnector::from(Arc::new(config))
            .connect(ServerName::try_from(HOST)?, tcp)
            .await?;
        let (mut sender, connection) =
            hyper::client::conn::http2::handshake(TokioExecutor::new(), TokioIo::new(tls)).await?;
        tokio::spawn(connection);

        let mut trailers = HeaderMap::new();
        trailers.insert("grpc-status", "0".parse()?);
        let frames = [
            Frame::data(Bytes::from_static(b"\x00\x00\x00\x00\x02\xff\xfe")),
            Frame::trailers(trailers),
        ];
        let body: ByteBody = BodyExt::boxed(StreamBody::new(futures_util::stream::iter(
            frames.map(Ok::<_, hyper::Error>),
        )));
        let request = Request::post(format!("https://{HOST}/agent.v1.Agent/Run?x=1"))
            .header("content-type", content_type)
            .header("authorization", "Bearer secret")
            .body(body)?;
        let reply = sender.send_request(request).await?.into_body();
        let reply = reply.collect().await?;
        let has_trailers = reply.trailers().is_some();
        Ok((reply.to_bytes(), has_trailers))
    }

    fn unrecorded(&self) -> Vec<UnrecordedReason> {
        let seen = self.mock.unrecorded.lock();
        seen.map(|seen| seen.iter().map(|(_, reason)| *reason).collect())
            .unwrap_or_default()
    }
}

#[tokio::test]
async fn grok_build_streams_are_relayed_and_recorded_without_a_price() -> TestResult {
    let session = start(&INTERCEPTED_HOSTS, Arc::new(MemoryStore::new())).await?;
    let ca = &session.gateway_ca;
    session.call(ca, "application/proto").await?;
    let (body, has_trailers) = session.call(ca, "application/connect+proto").await?;
    assert_eq!(&body[..], b"\x00\x00\x00\x00\x02\xff\xfe");
    assert!(has_trailers);

    for _ in 0..100 {
        if !session.mock.spends.lock().await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let turns = session.mock.turns.lock().await;
    let [turn] = turns.as_slice() else {
        return Err(format!("the unary call must not count, got {}", turns.len()).into());
    };
    assert_eq!(turn.provider, Provider::Xai);
    assert_eq!(turn.billing_mode, BillingMode::Subscription);
    assert_eq!(turn.endpoint, "/agent.v1.Agent/Run");
    assert_eq!(turn.model, "unknown");
    assert_eq!(turn.caller.host, "mac");
    assert_eq!(turn.catalog_cost_usd, None);
    assert_eq!(turn.cost_basis, Some(CostBasis::Unknown));
    assert_eq!(
        turn.request_headers
            .get("authorization")
            .map(String::as_str),
        Some("[REDACTED]")
    );
    assert!(session.unrecorded().is_empty());
    let _ = session.stop.send(true);
    Ok(())
}

#[tokio::test]
async fn a_host_outside_the_ca_is_never_decrypted() -> TestResult {
    let session = start(&["api.anthropic.com"], Arc::new(MemoryStore::new())).await?;
    session
        .call(&session.upstream_ca, "application/connect+proto")
        .await?;
    assert_eq!(session.unrecorded(), [UnrecordedReason::CaNotPermitted]);
    assert!(session.mock.turns.lock().await.is_empty());
    let _ = session.stop.send(true);
    Ok(())
}

/// A store that can go down after its list was read.
#[derive(Default)]
struct Flaky {
    store: MemoryStore,
    down: AtomicBool,
}

#[async_trait]
impl PassthroughStore for Flaky {
    async fn list_passthroughs(&self) -> Result<Vec<ConnectPassthrough>, GatewayError> {
        if self.down.load(Ordering::SeqCst) {
            return Err(GatewayError::Storage("down".to_owned()));
        }
        self.store.list_passthroughs().await
    }
    async fn set_passthrough(
        &self,
        host: String,
        reason: String,
    ) -> Result<ConnectPassthrough, GatewayError> {
        self.store.set_passthrough(host, reason).await
    }
    async fn delete_passthrough(&self, host: &str) -> Result<(), GatewayError> {
        self.store.delete_passthrough(host).await
    }
}

#[tokio::test]
async fn the_passthrough_switch_takes_effect_on_the_next_connection() -> TestResult {
    let store = Arc::new(Flaky::default());
    let kind = "application/connect+proto";
    // The proxy does not start without the list, and knows it before the first connection.
    store.down.store(true, Ordering::SeqCst);
    assert!(start(&INTERCEPTED_HOSTS, store.clone()).await.is_err());
    store.down.store(false, Ordering::SeqCst);
    store
        .set_passthrough(HOST.to_owned(), "from before".to_owned())
        .await?;
    let session = start(&INTERCEPTED_HOSTS, store.clone()).await?;
    store.down.store(true, Ordering::SeqCst);
    session.call(&session.upstream_ca, kind).await?;
    assert_eq!(session.unrecorded(), [UnrecordedReason::Passthrough]);
    store.down.store(false, Ordering::SeqCst);
    store.delete_passthrough(HOST).await?;
    session.call(&session.gateway_ca, kind).await?;

    store
        .set_passthrough(HOST.to_owned(), "pinned certificate".to_owned())
        .await?;
    session.call(&session.upstream_ca, kind).await?;
    store.down.store(true, Ordering::SeqCst);
    session.call(&session.upstream_ca, kind).await?;
    assert_eq!(session.unrecorded(), [UnrecordedReason::Passthrough; 3]);

    store.down.store(false, Ordering::SeqCst);
    store.delete_passthrough(HOST).await?;
    session.call(&session.gateway_ca, kind).await?;
    let _ = session.stop.send(true);
    Ok(())
}
