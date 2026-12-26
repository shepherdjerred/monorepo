//! How much memory the gateway uses for bodies built to take far more than their size.
//!
//! The gateway has a process of its own, so that the figures leave out its callers and providers.

mod memory_bounds_child;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{CONTENT_ENCODING, CONTENT_TYPE};
use axum::response::IntoResponse;
use axum::{Router, routing};
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use futures_util::future::try_join_all;
use llm_gateway::tls::{CertAuthority, INTERCEPTED_HOSTS};
use memory_bounds_child::{
    Addresses, GATEWAY_ONLY, HOST, Setup, TestResult, image_settings, run_gateway, serve, trusting,
};
use rustls::pki_types::ServerName;
use serde_json::Value;
use std::io::{BufRead, Write};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::{TlsAcceptor, TlsConnector};

const MIB: usize = 1024 * 1024;
/// The deployment, which runs on Linux, has a limit of 512 MiB. Other allocators keep more of what
/// was freed, so elsewhere the figures are only printed.
const MOST_MIB: u64 = if cfg!(target_os = "linux") {
    320
} else {
    u64::MAX
};
/// For large requests and long answers at the same time (380 MiB on Linux: >11% above the 337 MiB
/// emulated amd64 debug peak, well below the 512 MiB pod limit).
const MOST_MIB_WITH_ANSWERS: u64 = MOST_MIB.saturating_add(60);
const PATH: &str = "/backend-api/codex/responses";
const USAGE: &str = r#""model":"gpt-6-luna","usage":{"input_tokens":1000,"output_tokens":500}"#;

fn rss_kib(pid: u32) -> Option<u64> {
    if let Ok(status) = std::fs::read_to_string(format!("/proc/{pid}/status")) {
        let line = status.lines().find_map(|l| l.strip_prefix("VmRSS:"))?;
        return line.trim().strip_suffix(" kB")?.parse().ok();
    }
    let pid = pid.to_string();
    let ps = Command::new("ps").args(["-o", "rss=", "-p", &pid]).output();
    String::from_utf8(ps.ok()?.stdout).ok()?.trim().parse().ok()
}

/// Samples the resident memory of a process until it is stopped.
struct Peak {
    most_kib: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
}

impl Peak {
    fn start(pid: u32) -> Self {
        let peak = Self {
            most_kib: Arc::default(),
            stop: Arc::default(),
        };
        let (most_kib, stop) = (Arc::clone(&peak.most_kib), Arc::clone(&peak.stop));
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                most_kib.fetch_max(rss_kib(pid).unwrap_or(u64::MAX), Ordering::Relaxed);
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

/// The gateway's process, with its callers and providers in this one.
struct Gateway {
    process: Child,
    /// Kept open, because the test harness goes on to write to it.
    _output: std::io::BufReader<ChildStdout>,
    trusting: Arc<rustls::ClientConfig>,
    at: Addresses,
    archived: Arc<Mutex<Vec<Bytes>>>,
}

impl Drop for Gateway {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Gateway {
    async fn start(response: Vec<u8>) -> TestResult<Self> {
        let (ca_cert, ca_key, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;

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
        let setup = Setup {
            ca_cert,
            ca_key,
            upstream: upstream_addr,
            mocks: serve(mocks).await?,
        };

        let mut process = Command::new(std::env::current_exe()?)
            .arg("--nocapture")
            .env(GATEWAY_ONLY, "1")
            .envs(image_settings()?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let input = process.stdin.as_mut().ok_or("no input")?;
        writeln!(input, "{}", serde_json::to_string(&setup)?)?;
        // The test harness writes to the same output.
        let output = process.stdout.take().ok_or("no output")?;
        let mut output = std::io::BufReader::new(output);
        let mut line = String::new();
        while !line.contains('{') {
            line.clear();
            if output.read_line(&mut line)? == 0 {
                return Err("the gateway did not start".into());
            }
        }
        let at = serde_json::from_str(line.trim_start_matches(|c| c != '{'))?;
        Ok(Self {
            process,
            trusting: trusting(&ca)?,
            at,
            _output: output,
            archived,
        })
    }

    async fn through_connect(&self, request: &[u8]) -> TestResult<usize> {
        let mut stream = TcpStream::connect(&self.at.proxy).await?;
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

    /// Post `body`, again if the gateway was too busy for it: a slow build on a busy machine can take
    /// longer over the requests before it than the gateway lets one wait.
    async fn post(
        &self,
        client: &reqwest::Client,
        path: &str,
        body: &Bytes,
    ) -> reqwest::Result<reqwest::Response> {
        let mut tries = 0;
        loop {
            let request = client.post(format!("{}{path}", self.at.http));
            let request = request.bearer_auth(&self.at.key);
            let request = request.header("content-type", "application/json");
            let answer = request.body(body.clone()).send().await?;
            tries += 1;
            if answer.status() != reqwest::StatusCode::TOO_MANY_REQUESTS || tries == 20 {
                return Ok(answer);
            }
            println!("too busy for a request; sending it again");
        }
    }

    /// The turns as they were archived, once there are `count` of them.
    async fn turns(&self, count: usize) -> TestResult<Vec<Turn>> {
        let mut archived = Vec::new();
        for _ in 0..9000 {
            archived = self.archived.lock().map_err(|_| "poisoned")?.clone();
            if archived.len() >= count {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(archived.len() >= count, "not every turn was archived");
        let read = archived.iter().map(|upload| {
            let turn: Value = serde_json::from_reader(GzDecoder::new(&upload[..]))?;
            Ok(Turn {
                is_unparsed: ["requestBody", "responseBody"]
                    .map(|body| turn[body]["unparsed"] == true),
                model: turn["model"].as_str().unwrap_or_default().to_owned(),
                tokens: ["input_tokens", "output_tokens"].map(|kind| turn["usage"][kind].as_u64()),
            })
        });
        read.collect()
    }
}

#[derive(Debug)]
struct Turn {
    /// Whether its request and its response were left as text.
    is_unparsed: [bool; 2],
    model: String,
    tokens: [Option<u64>; 2],
}

#[test]
fn crafted_bodies_do_not_exhaust_memory() -> TestResult {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let gateway_only = std::env::var_os(GATEWAY_ONLY).is_some();
    let mut runtime = tokio::runtime::Builder::new_multi_thread();
    runtime.enable_all();
    if gateway_only {
        // Tokio takes the number of workers from the environment, as in the image.
        runtime.build()?.block_on(run_gateway())
    } else {
        runtime.worker_threads(4).build()?.block_on(measure())
    }
}

async fn measure() -> TestResult {
    const TURNS: usize = 8;
    // Just within what is captured of one body.
    let request = crafted_request(7 * MIB)?;
    let gateway = Gateway::start(crafted_response(7 * MIB)?).await?;
    let pid = gateway.process.id();
    let before = rss_kib(pid).ok_or("no memory reading")? / 1024;

    let peak = Peak::start(pid);
    let received = try_join_all((0..TURNS).map(|_| gateway.through_connect(&request))).await?;
    assert!(received.iter().all(|bytes| *bytes > 1000));
    // Bodies are archived as text, or cut short while the others use up the memory for them.
    let turns = gateway.turns(TURNS).await?;
    let as_text = |turn: &Turn| turn.is_unparsed == [true, true];
    assert!(turns.iter().any(as_text), "{turns:?}");
    let connect_peak = peak.mib();
    println!("CONNECT: {before} MiB before, {connect_peak} MiB at most");
    drop(peak);

    let peak = Peak::start(pid);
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
            let answer = gateway.post(&client, "/openai/v1/responses", &body).await?;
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
    let turns = gateway.turns(10 * TURNS).await?;
    let is_parsed = |turn: &Turn| turn.is_unparsed == [false, false];
    assert!(turns[TURNS..].iter().all(is_parsed), "{turns:?}");
    for turn in &turns {
        assert_eq!(turn.tokens, [Some(1000), Some(500)]);
        assert_eq!(turn.model, "gpt-6-luna");
    }
    let reverse_peak = peak.mib();
    println!("reverse proxy: {reverse_peak} MiB at most");

    let peak = Peak::start(pid);
    for ask in ["text", "dense"] {
        let messages = r#"{"role":"user","content":"a"},"#.repeat(20_000);
        let body = format!(
            r#"{{"model":"claude-opus-5","messages":[{messages}{{"role":"user","content":"{ask}"}}]}}"#
        );
        let body = Bytes::from(body);
        let sent = (0..3 * TURNS).map(|_| async {
            let path = "/v1/chat/completions";
            let answer = gateway.post(&client, path, &body).await?;
            let mut answer = answer.error_for_status()?;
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

    assert!(connect_peak < MOST_MIB, "{connect_peak} MiB");
    assert!(reverse_peak < MOST_MIB, "{reverse_peak} MiB");
    assert!(answers_peak < MOST_MIB_WITH_ANSWERS, "{answers_peak} MiB");
    Ok(())
}
