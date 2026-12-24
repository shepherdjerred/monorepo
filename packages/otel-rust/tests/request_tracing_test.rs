use std::error::Error;
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::routing::get;
use otel_rust::testing::Collector;
use otel_rust::{HttpTracer, SHUTDOWN_TIMEOUT, Sampler};
use serde_json::Value;
use tower::ServiceExt as _;

type TestResult = Result<(), Box<dyn Error>>;

const TRACE: &str = "0af7651916cd43dd8448eb211c80319c";
const PARENT: &str = "b7ad6b7169203331";

fn router(tracer: &HttpTracer) -> Router {
    tracer.instrument(
        Router::new()
            .route("/healthz", get(|| async { "ok" }))
            .route("/items/{id}", get(|| async { "item" }))
            .route("/broken", get(|| async { StatusCode::BAD_GATEWAY }))
            .fallback(|| async { StatusCode::NOT_FOUND }),
    )
}

async fn send(router: &Router, request: Request<Body>) -> Result<StatusCode, Box<dyn Error>> {
    Ok(router.clone().oneshot(request).await?.status())
}

fn request(target: &str, flags: Option<&str>) -> Result<Request<Body>, axum::http::Error> {
    let mut builder = Request::get(target);
    if let Some(flags) = flags {
        builder = builder.header("traceparent", format!("00-{TRACE}-{PARENT}-{flags}"));
    }
    builder.body(Body::empty())
}

/// The next `count` spans. Batching is by time, so they may span exports.
fn received(collector: &Collector, count: usize) -> Result<Vec<Value>, Box<dyn Error>> {
    let mut received = Vec::new();
    while received.len() < count {
        received.extend(spans(&collector.next_request()?)?);
    }
    Ok(received)
}

/// The spans of one export request.
fn spans(export: &str) -> Result<Vec<Value>, Box<dyn Error>> {
    let (_, body) = export.split_once("\r\n\r\n").ok_or("no request body")?;
    let body: Value = serde_json::from_str(body)?;
    let spans = body
        .pointer("/resourceSpans/0/scopeSpans/0/spans")
        .and_then(Value::as_array);
    Ok(spans.ok_or("no spans")?.clone())
}

#[tokio::test]
async fn exports_the_route_and_nothing_a_caller_sent() -> TestResult {
    let collector = Collector::accepting()?;
    let tracer = HttpTracer::start(&collector.endpoint(), "demo", Sampler::ALL);
    let router = router(&tracer);

    let mut item = request("/items/private-id?token=private-query", Some("01"))?;
    for name in ["authorization", "cookie", "user-agent", "x-api-key"] {
        item.headers_mut().insert(name, "private-header".parse()?);
    }
    send(&router, item).await?;
    let unknown = Request::builder()
        .method("PRIVATE")
        .uri("/private-path")
        .body(Body::empty())?;
    send(&router, unknown).await?;
    send(&router, request("/healthz", None)?).await?;
    tracer.shutdown().await;

    let first = collector.next_request()?;
    assert!(first.starts_with("POST /v1/traces HTTP/1.1\r\n"));
    assert!(first.contains(r#"{"key":"service.name","value":{"stringValue":"demo"}}"#));
    assert!(!first.to_lowercase().contains("private"), "{first}");
    let mut spans = spans(&first)?;
    spans.extend(received(&collector, 2 - spans.len())?);
    assert!(!format!("{spans:?}").to_lowercase().contains("private"));
    let names: Vec<_> = spans
        .iter()
        .filter_map(|span| span["name"].as_str())
        .collect();
    assert_eq!(names, ["GET /items/{id}", "_OTHER"]);
    let item = spans.first().ok_or("no span")?;
    assert_eq!(item["traceId"], TRACE);
    assert_eq!(item["parentSpanId"], PARENT);
    assert_eq!(item["kind"], 2);
    assert_eq!(tracer.dropped_spans(), 0);
    Ok(())
}

#[tokio::test]
async fn samples_successes_but_keeps_errors_and_the_callers_decision() -> TestResult {
    let collector = Collector::accepting()?;
    let tracer = HttpTracer::start(&collector.endpoint(), "demo", Sampler::percent(0));
    let router = router(&tracer);
    for (target, flags) in [
        ("/items/1", None),
        ("/items/1", Some("00")),
        ("/broken", None),
        ("/items/1", Some("01")),
    ] {
        send(&router, request(target, flags)?).await?;
    }
    tracer.shutdown().await;

    let spans = received(&collector, 2)?;
    let names: Vec<_> = spans
        .iter()
        .filter_map(|span| span["name"].as_str())
        .collect();
    assert_eq!(names, ["GET /broken", "GET /items/{id}"]);
    assert_eq!(spans.first().ok_or("no span")?["status"]["code"], 2);
    Ok(())
}

/// More requests than the queue holds, so the last ones find it full.
#[tokio::test]
async fn a_hanging_collector_drops_spans_instead_of_delaying_requests() -> TestResult {
    let collector = Collector::hanging()?;
    let tracer = HttpTracer::start(&collector.endpoint(), "demo", Sampler::ALL);
    let router = router(&tracer);
    let start = Instant::now();
    for _ in 0..5_000 {
        assert_eq!(
            send(&router, request("/items/1", None)?).await?,
            StatusCode::OK
        );
    }
    // An export alone would take its full five-second timeout.
    assert!(
        start.elapsed() < Duration::from_secs(4),
        "{:?}",
        start.elapsed()
    );
    assert!(tracer.dropped_spans() > 0);

    let start = Instant::now();
    tracer.shutdown().await;
    assert!(
        start.elapsed() < SHUTDOWN_TIMEOUT * 2,
        "{:?}",
        start.elapsed()
    );
    Ok(())
}

/// Shutting down only flushes the queue, so the test uses it between requests.
#[tokio::test]
async fn export_resumes_after_an_outage_and_never_follows_a_redirect() -> TestResult {
    let elsewhere = Collector::accepting()?;
    let collector = Collector::answering_first(vec![
        "503 Service Unavailable".to_owned(),
        format!(
            "307 Temporary Redirect\r\nlocation: {}/v1/traces",
            elsewhere.endpoint()
        ),
    ])?;
    let tracer = HttpTracer::start(&collector.endpoint(), "demo", Sampler::ALL);
    let router = router(&tracer);
    // Refused, redirected, then accepted.
    for dropped in [1, 2, 2] {
        send(&router, request("/items/1", None)?).await?;
        tracer.shutdown().await;
        assert_eq!(tracer.dropped_spans(), dropped);
        assert!(collector.next_request()?.contains("GET /items/{id}"));
    }
    assert!(elsewhere.is_drained());
    Ok(())
}

#[tokio::test]
async fn a_broken_collector_or_bad_endpoint_never_fails_requests() -> TestResult {
    // Closes every connection. It keeps its port, which another test's collector
    // could otherwise be given.
    let broken = std::net::TcpListener::bind("127.0.0.1:0")?;
    let addr = broken.local_addr()?;
    std::thread::spawn(move || broken.incoming().for_each(drop));
    for endpoint in [format!("http://{addr}"), "not a url".to_owned()] {
        let tracer = HttpTracer::start(&endpoint, "demo", Sampler::ALL);
        let router = router(&tracer);
        assert_eq!(
            send(&router, request("/items/1", None)?).await?,
            StatusCode::OK
        );
        let start = Instant::now();
        tracer.shutdown().await;
        assert!(
            start.elapsed() < SHUTDOWN_TIMEOUT * 2,
            "{:?}",
            start.elapsed()
        );
    }
    Ok(())
}
