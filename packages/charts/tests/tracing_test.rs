//! The real binary against a local collector. `SIGTERM` needs Unix.
#![cfg(unix)]

use std::error::Error;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::path::Path;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use charts::archive::build_chart_tgz;
use otel_rust::testing::{Collector, Service};
use tempfile::TempDir;

fn start(collector: &Collector, dir: &TempDir) -> std::io::Result<Service> {
    Service::start(
        Path::new(env!("CARGO_BIN_EXE_charts")),
        &collector.endpoint(),
        &[("CHARTS_DATA_DIR", dir.path())],
    )
}

/// Uploads `demo-1.0.0` and returns the whole response.
fn upload(service: &Service) -> Result<String, Box<dyn Error>> {
    let archive = build_chart_tgz("demo", "1.0.0", "1", "demo", None, "")?;
    let mut stream = service.connect()?;
    write!(
        stream,
        "POST /api/charts HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\
         authorization: Basic {}\r\ncontent-length: {}\r\n\r\n",
        STANDARD.encode("publisher:demo"),
        archive.len()
    )?;
    stream.write_all(&archive)?;
    let mut response = String::new();
    stream.read_to_string(&mut response)?;
    Ok(response)
}

/// Waits for a line of `/metrics`.
fn wait_for_metric(service: &Service, line: &str) -> Result<(), Box<dyn Error>> {
    let start = Instant::now();
    while !service
        .get("/metrics", "")?
        .contains(&format!("\n{line}\n"))
    {
        assert!(start.elapsed() < Duration::from_secs(10), "{line}");
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

#[test]
fn a_request_reaches_the_collector_without_its_secrets() -> Result<(), Box<dyn Error>> {
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = start(&collector, &dir)?;
    service.get(
        "/api/charts/private-chart?token=private-query",
        "authorization: Basic private-credential\r\n",
    )?;

    let export = collector.next_request()?;
    println!("{export}");
    assert!(export.contains(r#""name":"GET /api/charts/{name}""#));
    assert!(!export.contains("private"));
    assert!(service.terminate()?.0.success());
    Ok(())
}

#[test]
fn a_hanging_collector_delays_neither_requests_nor_exit() -> Result<(), Box<dyn Error>> {
    let (collector, dir) = (Collector::hanging()?, TempDir::new()?);
    let service = start(&collector, &dir)?;
    service.get("/api/summary", "")?;
    // An export is now stuck, and stays stuck for its five-second timeout.
    collector.next_request()?;
    assert!(service.get("/api/summary", "")?.starts_with("HTTP/1.1 200"));

    let (status, elapsed) = service.terminate()?;
    println!("exited after {elapsed:?}");
    assert!(status.success());
    assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
    Ok(())
}

/// Without a trust store no HTTP client can be built, for traces or for Flags.
#[test]
fn a_host_without_ca_certificates_serves_untraced_and_accepts_uploads() -> Result<(), Box<dyn Error>>
{
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = Service::start(
        Path::new(env!("CARGO_BIN_EXE_charts")),
        &collector.endpoint(),
        &[
            ("CHARTS_DATA_DIR", dir.path()),
            ("SSL_CERT_FILE", Path::new("/nonexistent")),
            ("SSL_CERT_DIR", Path::new("/nonexistent")),
            ("FEATURE_FLAGS_MODE", Path::new("flags")),
            ("FLAGS_URL", Path::new("http://127.0.0.1:1")),
            ("FLAGS_DEPLOYMENT", Path::new("charts/prod")),
            ("CHARTS_QUOTA_BYTES", Path::new("1")),
            ("CHARTS_BASIC_AUTH_USER", Path::new("publisher")),
            ("CHARTS_BASIC_AUTH_PASS", Path::new("demo")),
        ],
    )?;
    assert!(service.get("/api/summary", "")?.starts_with("HTTP/1.1 200"));
    let answer = upload(&service)?;
    assert!(answer.starts_with("HTTP/1.1 201"), "{answer}");
    wait_for_metric(
        &service,
        r#"charts_over_quota_uploads_total{decision="accepted_flag_unavailable"} 1"#,
    )?;
    wait_for_metric(&service, "charts_quota_flag_readable 0")?;
    assert!(service.terminate()?.0.success());
    assert!(collector.is_drained());
    Ok(())
}

/// The binary reads the flag at startup, and again for the upload it refuses.
#[test]
fn the_flag_reaches_the_quota_gate() -> Result<(), Box<dyn Error>> {
    let enabled = "200 OK\r\ncontent-length: 16\r\n\r\n{\"enabled\":true}".to_owned();
    let flags = Collector::answering_first(vec![enabled.clone(), enabled])?;
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = Service::start(
        Path::new(env!("CARGO_BIN_EXE_charts")),
        &collector.endpoint(),
        &[
            ("CHARTS_DATA_DIR", dir.path()),
            ("FEATURE_FLAGS_MODE", Path::new("flags")),
            ("FLAGS_URL", Path::new(&flags.endpoint())),
            ("FLAGS_DEPLOYMENT", Path::new("charts/prod")),
            ("CHARTS_QUOTA_BYTES", Path::new("1")),
            ("CHARTS_BASIC_AUTH_USER", Path::new("publisher")),
            ("CHARTS_BASIC_AUTH_PASS", Path::new("demo")),
        ],
    )?;
    wait_for_metric(&service, "charts_quota_flag_readable 1")?;
    wait_for_metric(&service, "charts_quota_enforcement_enabled 1")?;
    let answer = upload(&service)?;
    assert!(answer.starts_with("HTTP/1.1 507"), "{answer}");
    wait_for_metric(
        &service,
        r#"charts_over_quota_uploads_total{decision="rejected"} 1"#,
    )?;
    assert!(service.terminate()?.0.success());
    Ok(())
}

#[test]
fn an_upload_in_flight_at_shutdown_finishes_and_is_traced() -> Result<(), Box<dyn Error>> {
    let (collector, dir) = (Collector::accepting()?, TempDir::new()?);
    let service = Service::start(
        Path::new(env!("CARGO_BIN_EXE_charts")),
        &collector.endpoint(),
        &[
            ("CHARTS_DATA_DIR", dir.path()),
            ("CHARTS_BASIC_AUTH_USER", Path::new("publisher")),
            ("CHARTS_BASIC_AUTH_PASS", Path::new("demo")),
        ],
    )?;
    let archive = build_chart_tgz("demo", "1.0.0", "1", "demo", None, "")?;
    let (first, rest) = archive.split_at(archive.len() / 2);

    let mut upload = service.connect()?;
    write!(
        upload,
        "POST /api/charts HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\
         authorization: Basic {}\r\nexpect: 100-continue\r\ncontent-length: {}\r\n\r\n",
        STANDARD.encode("publisher:demo"),
        archive.len()
    )?;
    // The service asks for the body, so its handler is waiting on it.
    let mut response = BufReader::new(upload.try_clone()?);
    let mut line = String::new();
    response.read_line(&mut line)?;
    assert_eq!(line, "HTTP/1.1 100 Continue\r\n");
    upload.write_all(first)?;
    service.begin_shutdown()?;
    upload.write_all(rest)?;

    let mut answer = String::new();
    response.read_to_string(&mut answer)?;
    assert!(answer.contains("HTTP/1.1 201 Created"), "{answer}");
    assert!(service.wait_for_exit()?.success());
    let export = collector.next_request()?;
    assert!(export.contains(r#""name":"POST /api/charts""#), "{export}");
    assert!(export.contains(r#""intValue":"201""#), "{export}");

    let restarted = start(&collector, &dir)?;
    let mut download = restarted.connect()?;
    write!(
        download,
        "GET /charts/demo-1.0.0.tgz HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n"
    )?;
    let mut response = Vec::new();
    download.read_to_end(&mut response)?;
    let body = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .and_then(|end| response.get(end + 4..))
        .ok_or("the download has no body")?;
    assert!(response.starts_with(b"HTTP/1.1 200"));
    assert_eq!(body, archive.as_slice());
    Ok(())
}

#[test]
fn metrics_count_the_spans_a_failing_collector_loses() -> Result<(), Box<dyn Error>> {
    let collector = Collector::answering_first(vec!["503 Service Unavailable".to_owned()])?;
    let dir = TempDir::new()?;
    let service = start(&collector, &dir)?;
    service.get("/api/summary", "")?;
    wait_for_metric(&service, "charts_dropped_spans_total 1")?;
    assert!(service.terminate()?.0.success());
    Ok(())
}
