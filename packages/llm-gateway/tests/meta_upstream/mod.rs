//! A TLS server that stands in for `api.meta.ai` and answers one request.

use rcgen::{CertificateParams, DnType, KeyPair, SanType};
use rustls::RootCertStore;
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

/// Starts the server. Returns its address and a client config that trusts it.
pub async fn spawn(
    provider: fn() -> CryptoProvider,
) -> Result<(SocketAddr, Arc<rustls::ClientConfig>), Box<dyn std::error::Error>> {
    // Sign a mock upstream cert for api.meta.ai using a separate self-signed test root so upstream TLS is verified cleanly.
    let mut root_params = CertificateParams::default();
    root_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    root_params
        .distinguished_name
        .push(DnType::CommonName, "Test Upstream Root");
    let root_key = KeyPair::generate()?;
    let root_cert = root_params.self_signed(&root_key)?;

    let mut leaf_params = CertificateParams::new(vec!["api.meta.ai".to_owned()])?;
    leaf_params.subject_alt_names = vec![SanType::DnsName("api.meta.ai".try_into()?)];
    let leaf_key = KeyPair::generate()?;
    let leaf_cert = leaf_params.signed_by(
        &leaf_key,
        &rcgen::Issuer::from_params(&root_params, &root_key),
    )?;

    let upstream_server_cfg = Arc::new(
        rustls::ServerConfig::builder_with_provider(Arc::new(provider()))
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(leaf_cert.der().to_vec())],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key.serialize_der())),
            )?,
    );
    let upstream_acceptor = TlsAcceptor::from(upstream_server_cfg);

    let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
    let upstream_addr = upstream_listener.local_addr()?;
    tokio::spawn(async move {
        if let Ok((stream, _)) = upstream_listener.accept().await
            && let Ok(mut tls_stream) = upstream_acceptor.accept(stream).await
        {
            let mut buf = [0u8; 4096];
            let _ = tls_stream.read(&mut buf).await;
            let sse = concat!(
                "event: response.completed\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"model\":\"muse-wonder-1.0-contributor\",\"usage\":{\"input_tokens\":100,\"input_tokens_details\":{\"cached_tokens\":20},\"output_tokens\":25,\"output_tokens_details\":{\"reasoning_tokens\":5},\"total_tokens\":125}}}\n\n",
                "event: response.subscription_usage\n",
                "data: {\"type\":\"response.subscription_usage\",\"tier\":\"Muse Code High Usage\",\"window\":{\"used_percent\":11,\"window_duration_mins\":300,\"resets_at\":1797417112},\"weekly\":{\"used_percent\":19,\"resets_at\":1797811200}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            let _ = tls_stream.write_all(resp.as_bytes()).await;
            let _ = tls_stream.shutdown().await;
        }
    });

    // Build upstream ClientConfig trusting the mock upstream root.
    let mut upstream_roots = RootCertStore::empty();
    upstream_roots.add(CertificateDer::from(root_cert.der().to_vec()))?;
    let client_cfg = Arc::new(
        rustls::ClientConfig::builder_with_provider(Arc::new(provider()))
            .with_safe_default_protocol_versions()?
            .with_root_certificates(upstream_roots)
            .with_no_client_auth(),
    );

    Ok((upstream_addr, client_cfg))
}
