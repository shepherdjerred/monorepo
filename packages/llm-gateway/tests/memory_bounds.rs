//! How much memory the gateway uses for bodies built to take far more than their size.
//!
//! The measurement has a process of its own, because it covers the whole process.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{CONTENT_ENCODING, CONTENT_TYPE};
use axum::response::IntoResponse;
use axum::{Router, routing};
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use futures_util::future::try_join_all;
use llm_gateway::auth::generate_virtual_key;
use llm_gateway::catalog::ModelCatalog;
use llm_gateway::config::GatewayConfig;
use llm_gateway::connect::{ConnectProxy, ConnectProxyState};
use llm_gateway::db::MemoryStore;
use llm_gateway::metrics::TelemetryPipeline;
use llm_gateway::policy::PolicyEngine;
use llm_gateway::reverse_proxy::{ReverseProxyState, router};
use llm_gateway::tls::{CertAuthority, INTERCEPTED_HOSTS};
use llm_gateway::types::{
    BillingMode, CreateVirtualKeyInput, GatewayStore, TraceArchiveRow, TraceQuery,
};
use rustls::pki_types::ServerName;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_rustls::{TlsAcceptor, TlsConnector};

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

const MIB: usize = 1024 * 1024;
/// The deployment, which runs on Linux, has a limit of 512 MiB. Other allocators keep more of what
/// was freed, so elsewhere the figures are only printed.
const MOST_MIB: u64 = if cfg!(target_os = "linux") {
    320
} else {
    u64::MAX
};
/// For large requests and long answers at the same time, with their client in this process too.
const MOST_MIB_WITH_ANSWERS: u64 = MOST_MIB.saturating_add(80);
const HOST: &str = "chatgpt.com";
const PATH: &str = "/backend-api/codex/responses";
const USAGE: &str = r#""model":"gpt-6-luna","usage":{"input_tokens":1000,"output_tokens":500}"#;

fn rss_kib() -> Option<u64> {
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        let line = status.lines().find_map(|l| l.strip_prefix("VmRSS:"))?;
        return line.trim().strip_suffix(" kB")?.parse().ok();
    }
    let pid = std::process::id().to_string();
    let ps = Command::new("ps").args(["-o", "rss=", "-p", &pid]).output();
    String::from_utf8(ps.ok()?.stdout).ok()?.trim().parse().ok()
}

/// Samples the resident memory of this process until it is stopped.
struct Peak {
    most_kib: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
}

impl Peak {
    fn start() -> Self {
        let peak = Self {
            most_kib: Arc::default(),
            stop: Arc::default(),
        };
        let (most_kib, stop) = (Arc::clone(&peak.most_kib), Arc::clone(&peak.stop));
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                most_kib.fetch_max(rss_kib().unwrap_or(u64::MAX), Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(2));
            }
        });
        peak
    }

    fn mib(&self) -> u64 {
        self.most_kib.load(Ordering::Relaxed) / 1024
    }
}

impl Drop for Peak {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn gzip(parts: &[&str], filler: &str, bytes: usize) -> TestResult<Vec<u8>> {
    let block = filler.repeat(MIB / 16 / filler.len());
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    for (position, part) in parts.iter().enumerate() {
        if position > 0 {
            for _ in 0..bytes / block.len() {
                encoder.write_all(block.as_bytes())?;
            }
        }
        encoder.write_all(part.as_bytes())?;
    }
    Ok(encoder.finish()?)
}

/// A compressed event stream whose events are mostly one-field objects.
fn crafted_response(bytes: usize) -> TestResult<Vec<u8>> {
    let end = format!(
        "{{}}]}}\n\ndata: {{\"type\":\"response.completed\",\"response\":{{{USAGE}}}}}\n\n"
    );
    gzip(&["data: {\"x\":[", &end], r#"{"":0},"#, bytes)
}

fn crafted_request(bytes: usize) -> TestResult<Vec<u8>> {
    gzip(
        &[r#"{"model":"gpt-6-luna","input":["#, "{}]}"],
        r#"{"":0},"#,
        bytes,
    )
}

/// Reads one HTTP/1.1 message from the stream, returning its body.
async fn read_message<S: AsyncReadExt + Unpin>(stream: S) -> TestResult<Vec<u8>> {
    let mut reader = BufReader::new(stream);
    let mut length = 0;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).await?;
        let line = line.trim().to_ascii_lowercase();
        if line.is_empty() {
            break;
        }
        if let Some(value) = line.strip_prefix("content-length:") {
            length = value.trim().parse()?;
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).await?;
    Ok(body)
}

/// Claude's answers: one about as long as is translated, and one with about as many values. They
/// are shared, because this process is the provider too.
fn long_answers() -> [Bytes; 2] {
    let text = "x".repeat(4 * MIB - 1024);
    let text = format!(r#"{{"type":"text","text":"{text}"}}"#);
    let objects = r#"{"":0},"#.repeat(60_000);
    let dense =
        format!(r#"{{"type":"tool_use","id":"t","name":"f","input":{{"x":[{objects}0]}}}}"#);
    [text, dense].map(|block| {
        let usage = r#""usage":{"input_tokens":1,"output_tokens":1}"#;
        format!(r#"{{"id":"m","content":[{block}],"stop_reason":"end_turn",{usage}}}"#).into()
    })
}

struct Gateway {
    trusting: Arc<rustls::ClientConfig>,
    proxy: String,
    http: String,
    key: String,
    store: Arc<MemoryStore>,
    archived: Arc<Mutex<Vec<Bytes>>>,
}

impl Gateway {
    async fn start(response: Vec<u8>) -> TestResult<Self> {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let (_, _, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
        let ca = Arc::new(ca);
        let mut roots = rustls::RootCertStore::empty();
        roots.add(ca.ca_cert_der().clone())?;
        let trusting = Arc::new(
            rustls::ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::aws_lc_rs::default_provider(),
            ))
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth(),
        );

        let response = Bytes::from(response);
        let upstream = TcpListener::bind("127.0.0.1:0").await?;
        let upstream_addr = upstream.local_addr()?;
        let acceptor = TlsAcceptor::from(ca.server_config_for_host(HOST).await?);
        let body = response.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = upstream.accept().await {
                let (acceptor, body) = (acceptor.clone(), body.clone());
                tokio::spawn(async move {
                    let Ok(mut stream) = acceptor.accept(stream).await else {
                        return;
                    };
                    let _ = read_message(&mut stream).await;
                    let head = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-encoding: gzip\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(&body).await;
                    let _ = stream.shutdown().await;
                });
            }
        });

        let archived: Arc<Mutex<Vec<Bytes>>> = Arc::default();
        let [text, dense] = long_answers();
        let mocks = Router::new()
            .route(
                "/v1/responses",
                routing::post(move |request: Bytes| async move {
                    if request.len() < MIB / 16 {
                        let headers = [(CONTENT_TYPE, "application/json")];
                        return (headers, format!("{{{USAGE}}}")).into_response();
                    }
                    let headers = [
                        (CONTENT_TYPE, "text/event-stream"),
                        (CONTENT_ENCODING, "gzip"),
                    ];
                    (headers, response).into_response()
                }),
            )
            .route(
                "/v1/messages",
                routing::post(move |request: Bytes| async move {
                    let is_dense = request.windows(5).any(|part| part == b"dense");
                    let answer = if is_dense { dense } else { text };
                    ([(CONTENT_TYPE, "application/json")], answer)
                }),
            )
            .route("/v1/traces", routing::post(async |_: Bytes| {}))
            .fallback(
                async |State(archived): State<Arc<Mutex<Vec<Bytes>>>>, body: Bytes| {
                    if let Ok(mut archived) = archived.lock() {
                        archived.push(body);
                    }
                },
            )
            .layer(axum::extract::DefaultBodyLimit::disable())
            .with_state(Arc::clone(&archived));
        let mocks_url = serve(mocks).await?;

        let mut config = GatewayConfig::from_env()?;
        config.seaweedfs_endpoint = Some(mocks_url.clone());
        config.seaweedfs_access_key = Some("test".to_owned());
        config.seaweedfs_secret_key = Some("test".to_owned());
        config.otlp_endpoint = Some(mocks_url.clone());
        config.upstream_urls.openai.clone_from(&mocks_url);
        config.upstream_keys.openai = Some("test".to_owned());
        config.upstream_urls.anthropic = mocks_url;
        config.upstream_keys.anthropic = Some("test".to_owned());
        let config = Arc::new(config);
        let catalog = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let catalog = catalog.join("../llm-models/src/catalog.json");
        let catalog = Arc::new(ModelCatalog::from_file(&catalog)?);
        let store = Arc::new(MemoryStore::new());
        let telemetry = Arc::new(TelemetryPipeline::from_config(&config, store.clone())?);

        let state = ConnectProxyState::new(ca, telemetry.clone(), store.clone())?
            .with_upstream_overrides(HashMap::from([(HOST.to_owned(), upstream_addr)]))
            .with_upstream_client_config(Arc::clone(&trusting))
            .with_catalog(catalog.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let proxy = listener.local_addr()?.to_string();
        tokio::spawn(async move {
            let (_running, shutdown) = watch::channel(false);
            let _ = ConnectProxy::serve(listener, Arc::new(state), shutdown).await;
        });

        let (key, prefix, hash) = generate_virtual_key();
        let input = CreateVirtualKeyInput {
            name: "crafted".to_owned(),
            ..CreateVirtualKeyInput::default()
        };
        store.create_virtual_key(input, prefix, hash).await?;
        let policy = Arc::new(PolicyEngine::new(store.clone()));
        let state = ReverseProxyState::new(config, store.clone(), policy, catalog, telemetry)?;
        Ok(Self {
            trusting,
            proxy,
            http: serve(router(Arc::new(state))).await?,
            key,
            store,
            archived,
        })
    }

    async fn through_connect(&self, request: &[u8]) -> TestResult<usize> {
        let mut stream = TcpStream::connect(&self.proxy).await?;
        let connect = format!("CONNECT {HOST}:443 HTTP/1.1\r\nhost: {HOST}:443\r\n\r\n");
        stream.write_all(connect.as_bytes()).await?;
        let mut head = [0; 256];
        let _ = stream.read(&mut head).await?;
        let connector = TlsConnector::from(Arc::clone(&self.trusting));
        let mut stream = connector
            .connect(ServerName::try_from(HOST)?, stream)
            .await?;
        let head = format!(
            "POST {PATH} HTTP/1.1\r\nhost: {HOST}\r\ncontent-type: application/json\r\ncontent-encoding: gzip\r\ncontent-length: {}\r\n\r\n",
            request.len()
        );
        stream.write_all(head.as_bytes()).await?;
        stream.write_all(request).await?;
        Ok(read_message(stream).await?.len())
    }

    async fn traces(&self, mode: BillingMode, count: usize) -> TestResult<Vec<TraceArchiveRow>> {
        let query = TraceQuery {
            limit: Some(1000),
            ..TraceQuery::default()
        };
        for _ in 0..9000 {
            let rows = self.store.query_traces(query.clone()).await?;
            let rows: Vec<_> = rows
                .into_iter()
                .filter(|row| row.billing_mode == mode)
                .collect();
            if rows.len() >= count {
                return Ok(rows);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        Err("not every turn was recorded".into())
    }

    /// Whether the request and response of each archived turn were left as text.
    async fn is_unparsed(&self, count: usize) -> TestResult<Vec<[bool; 2]>> {
        let mut archived = Vec::new();
        for _ in 0..9000 {
            archived = self.archived.lock().map_err(|_| "poisoned")?.clone();
            if archived.len() >= count {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        archived
            .iter()
            .map(|upload| {
                let mut text = String::new();
                GzDecoder::new(&upload[..]).read_to_string(&mut text)?;
                let envelope: Value = serde_json::from_str(&text)?;
                Ok(["requestBody", "responseBody"].map(|b| envelope[b]["unparsed"] == true))
            })
            .collect()
    }
}

async fn serve(app: Router) -> TestResult<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(url)
}

/// Measures in a second process, which has the allocator set up as in the Dockerfile.
#[test]
fn crafted_bodies_do_not_exhaust_memory() -> TestResult {
    const SETTING: (&str, &str) = ("MALLOC_ARENA_MAX", "2");
    if std::env::var(SETTING.0).is_ok_and(|value| value == SETTING.1) {
        return tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()?
            .block_on(measure());
    }
    let status = Command::new(std::env::current_exe()?)
        .arg("--nocapture")
        .env(SETTING.0, SETTING.1)
        .status()?;
    assert!(status.success());
    Ok(())
}

async fn measure() -> TestResult {
    const TURNS: usize = 8;
    // Just within what is captured of one body.
    let request = crafted_request(7 * MIB)?;
    let gateway = Gateway::start(crafted_response(7 * MIB)?).await?;
    let before = rss_kib().ok_or("no memory reading")? / 1024;

    let peak = Peak::start();
    let received = try_join_all((0..TURNS).map(|_| gateway.through_connect(&request))).await?;
    assert!(received.iter().all(|bytes| *bytes > 1000));
    let mut turns = gateway.traces(BillingMode::Subscription, TURNS).await?;
    // Bodies are archived as text, or cut short while the others use up the memory for them.
    let archived = gateway.is_unparsed(TURNS).await?;
    println!("left as text: {archived:?}");
    assert!(archived.contains(&[true, true]), "{archived:?}");
    let connect_peak = peak.mib();
    println!("CONNECT: {before} MiB before, {connect_peak} MiB at most");
    drop(peak);

    let peak = Peak::start();
    let client = reqwest::Client::new();
    // One with more structure than is allowed, the largest that is, and many small ones.
    for (objects, expected, sends) in [
        (MIB, 413, TURNS),
        (66_000, 200, TURNS),
        (129, 200, 8 * TURNS),
    ] {
        let objects = r#"{"":0},"#.repeat(objects);
        let body = format!(r#"{{"model":"gpt-6-luna","input":[{objects}{{}}]}}"#);
        let body = Bytes::from(body);
        let sent = (0..sends).map(|_| async {
            let url = format!("{}/openai/v1/responses", gateway.http);
            let request = client.post(url).bearer_auth(&gateway.key);
            let request = request.header("content-type", "application/json");
            let answer = request.body(body.clone()).send().await?;
            let status = answer.status().as_u16();
            answer.bytes().await?;
            Ok::<_, reqwest::Error>(status)
        });
        let statuses = try_join_all(sent).await?;
        assert!(
            statuses.iter().all(|status| *status == expected),
            "{statuses:?}"
        );
        println!(
            "{} MiB after {sends} requests of {} KiB",
            peak.mib(),
            body.len() / 1024
        );
    }
    turns.extend(gateway.traces(BillingMode::Api, 9 * TURNS).await?);
    let archived = gateway.is_unparsed(10 * TURNS).await?;
    assert_eq!(archived[TURNS..], [[false, false]; 9 * TURNS]);
    let reverse_peak = peak.mib();
    println!("reverse proxy: {reverse_peak} MiB at most");

    let peak = Peak::start();
    for ask in ["text", "dense"] {
        let messages = r#"{"role":"user","content":"a"},"#.repeat(20_000);
        let body = format!(
            r#"{{"model":"claude-opus-5","messages":[{messages}{{"role":"user","content":"{ask}"}}]}}"#
        );
        let body = Bytes::from(body);
        let sent = (0..3 * TURNS).map(|_| async {
            let url = format!("{}/v1/chat/completions", gateway.http);
            let request = client.post(url).bearer_auth(&gateway.key);
            let request = request.header("content-type", "application/json");
            let mut answer = request
                .body(body.clone())
                .send()
                .await?
                .error_for_status()?;
            let mut length = 0;
            while let Some(part) = answer.chunk().await? {
                length += part.len();
            }
            Ok::<_, reqwest::Error>(length)
        });
        let lengths = try_join_all(sent).await?;
        assert!(
            lengths.iter().all(|length| *length > MIB / 4),
            "{lengths:?}"
        );
        println!("{} MiB after long answers ({ask})", peak.mib());
    }
    let answers_peak = peak.mib();

    for turn in &turns {
        assert_eq!((turn.input_tokens, turn.output_tokens), (1000, 500));
        assert_eq!(turn.model, "gpt-6-luna");
    }
    assert!(connect_peak < MOST_MIB, "{connect_peak} MiB");
    assert!(reverse_peak < MOST_MIB, "{reverse_peak} MiB");
    assert!(answers_peak < MOST_MIB_WITH_ANSWERS, "{answers_peak} MiB");
    Ok(())
}
