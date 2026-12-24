//! The real binary against a local collector. `SIGTERM` needs Unix.
#![cfg(unix)]

use std::error::Error;
use std::io::{Read as _, Write as _};
use std::path::Path;
use std::time::{Duration, Instant};

use otel_rust::testing::{Collector, Service};
use tempfile::TempDir;

/// Marks the request as sampled, so the 10% rate does not drop it.
const SAMPLED: &str = "traceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\r\n";

fn start(collector: &Collector, dir: &TempDir) -> std::io::Result<Service> {
    Service::start(
        Path::new(env!("CARGO_BIN_EXE_ci-cache")),
        &collector.endpoint(),
        &[("CI_CACHE_DATA_DIR", dir.path())],
    )
}

#[test]
fn each_protocol_is_traced_without_its_keys_or_credentials() -> Result<(), Box<dyn Error>> {
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = start(&collector, &dir)?;
    for path in ["/v8/artifacts", "/cache", "/sccache"] {
        service.get(
            &format!("{path}/private-key?teamId=private-team"),
            &format!("{SAMPLED}authorization: Bearer private-token\r\n"),
        )?;
    }
    let (status, _) = service.terminate()?;
    assert!(status.success());

    let export = collector.requests_until(&[
        r#""name":"GET /v8/artifacts/{hash}""#,
        r#""name":"GET /cache/{*key}""#,
        r#""name":"GET /sccache/{*path}""#,
    ])?;
    println!("{export}");
    assert!(!export.contains("private"));
    Ok(())
}

#[test]
fn a_hanging_collector_delays_neither_requests_nor_exit() -> Result<(), Box<dyn Error>> {
    let (collector, dir) = (Collector::hanging()?, TempDir::new()?);
    let service = start(&collector, &dir)?;
    service.get("/api/summary", SAMPLED)?;
    // An export is now stuck, and stays stuck for its five-second timeout.
    collector.next_request()?;
    assert!(service.get("/api/summary", "")?.starts_with("HTTP/1.1 200"));

    let (status, elapsed) = service.terminate()?;
    println!("exited after {elapsed:?}");
    assert!(status.success());
    assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
    Ok(())
}

/// Without a trust store the export client cannot be built.
#[test]
fn a_host_without_ca_certificates_serves_untraced() -> Result<(), Box<dyn Error>> {
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = Service::start(
        Path::new(env!("CARGO_BIN_EXE_ci-cache")),
        &collector.endpoint(),
        &[
            ("CI_CACHE_DATA_DIR", dir.path()),
            ("SSL_CERT_FILE", Path::new("/nonexistent")),
            ("SSL_CERT_DIR", Path::new("/nonexistent")),
        ],
    )?;
    let response = service.get("/api/summary", SAMPLED)?;
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(service.terminate()?.0.success());
    assert!(collector.is_drained());
    Ok(())
}

#[test]
fn a_large_artifact_streams_through_unchanged() -> Result<(), Box<dyn Error>> {
    /// More than the socket buffers hold, so an unread download stays open.
    const SIZE: usize = 32 * 1024 * 1024;
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = Service::start(
        Path::new(env!("CARGO_BIN_EXE_ci-cache")),
        &collector.endpoint(),
        &[
            ("CI_CACHE_DATA_DIR", dir.path()),
            ("TURBO_TOKEN", Path::new("demo")),
        ],
    )?;
    let artifact: Vec<u8> = (0_u8..=250).cycle().take(SIZE).collect();
    let head = |method: &str, extra: &str| {
        format!(
            "{method} /v8/artifacts/large HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\
             authorization: Bearer demo\r\n{SAMPLED}{extra}\r\n"
        )
    };

    let step = |name: &'static str| move |err: std::io::Error| format!("{name}: {err}");
    let mut upload = service.connect()?;
    upload.write_all(head("PUT", &format!("content-length: {SIZE}\r\n")).as_bytes())?;
    upload.write_all(&artifact).map_err(step("upload"))?;
    let mut stored = String::new();
    upload
        .read_to_string(&mut stored)
        .map_err(step("upload answer"))?;
    assert!(stored.starts_with("HTTP/1.1 2"), "{stored}");

    let mut download = service.connect()?;
    download.write_all(head("GET", "").as_bytes())?;
    // Both spans arrive while the download is unread: tracing neither buffers
    // the body nor waits for its end.
    collector
        .requests_until(&[
            r#""name":"PUT /v8/artifacts/{hash}""#,
            r#""name":"GET /v8/artifacts/{hash}""#,
        ])
        .map_err(step("spans"))?;
    let mut response = Vec::new();
    download
        .read_to_end(&mut response)
        .map_err(step("download"))?;
    assert!(response.starts_with(b"HTTP/1.1 200 OK\r\n"));
    assert!(response.ends_with(&artifact), "{} bytes", response.len());
    assert!(service.terminate()?.0.success());
    Ok(())
}

#[test]
fn metrics_count_the_spans_a_failing_collector_loses() -> Result<(), Box<dyn Error>> {
    let collector = Collector::answering_first(vec!["503 Service Unavailable".to_owned()])?;
    let dir = TempDir::new()?;
    let service = start(&collector, &dir)?;
    service.get("/api/summary", SAMPLED)?;
    let start = Instant::now();
    while !service
        .get("/metrics", "")?
        .contains("\nci_cache_dropped_spans_total 1\n")
    {
        assert!(start.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(service.terminate()?.0.success());
    Ok(())
}
