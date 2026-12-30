//! Uploads past `CHARTS_QUOTA_BYTES`: refused whole, or accepted and counted
//! when the enforcement flag is off or unreadable.

use std::error::Error;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode as AxumStatus};
use axum::response::IntoResponse as _;
use axum::routing::post;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use charts::archive::{ParsedChartArchive, build_chart_tgz, parse_chart_archive};
use charts::auth::BasicAuthCredentials;
use charts::error::AppError;
use charts::metrics::AppMetrics;
use charts::quota::{ENFORCEMENT_FLAG_KEY, QuotaEnforcement, QuotaGate};
use charts::routes::{AppState, build_router};
use charts::storage::{ChartStore, UploadOutcome};
use charts::yank::ReferenceChecker;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWriteExt as _, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::io::ReaderStream;
use tower::ServiceExt as _;

type TestResult = Result<(), Box<dyn Error>>;

fn chart(name: &str, version: &str) -> Result<(Vec<u8>, ParsedChartArchive), AppError> {
    let archive = build_chart_tgz(name, version, version, "quota test chart", None, "a: 1\n")?;
    let parsed = parse_chart_archive(&archive)?;
    Ok((archive, parsed))
}

async fn serve(app: Router) -> Result<SocketAddr, std::io::Error> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move { axum::serve(listener, app).await });
    Ok(addr)
}

struct Charts {
    addr: SocketAddr,
    router: Router,
    data_dir: PathBuf,
    metrics: AppMetrics,
    temp: TempDir,
}

impl Charts {
    async fn start(quota: u64, enforcement: QuotaEnforcement) -> Result<Self, Box<dyn Error>> {
        Self::open(TempDir::new()?, quota, enforcement).await
    }

    async fn open(
        temp: TempDir,
        quota: u64,
        enforcement: QuotaEnforcement,
    ) -> Result<Self, Box<dyn Error>> {
        let data_dir = temp.path().join("data");
        let metrics = AppMetrics::new(quota);
        let gate = QuotaGate::new(quota, enforcement, metrics.clone());
        let store = ChartStore::open(&data_dir, gate)?;
        let router = build_router(AppState {
            store,
            metrics: metrics.clone(),
            basic_auth: Some(BasicAuthCredentials::new("ci", "pass")),
            yank_token: None,
            reference_checker: ReferenceChecker::unconfigured(),
            static_dir: temp.path().join("client"),
        });
        let addr = serve(router.clone()).await?;
        Ok(Self {
            addr,
            router,
            data_dir,
            metrics,
            temp,
        })
    }

    async fn upload(&self, archive: &[u8]) -> Result<(StatusCode, Value), Box<dyn Error>> {
        let response = Client::new()
            .post(format!("http://{}/api/charts", self.addr))
            .basic_auth("ci", Some("pass"))
            .body(archive.to_vec())
            .send()
            .await?;
        Ok((response.status(), response.json().await?))
    }

    async fn get(&self, path: &str) -> Result<reqwest::Response, reqwest::Error> {
        Client::new()
            .get(format!("http://{}{path}", self.addr))
            .send()
            .await
    }

    /// The repository index and the bytes the quota counts.
    async fn index_and_usage(&self) -> Result<(String, String), Box<dyn Error>> {
        let index = self.get("/index.yaml").await?.text().await?;
        let metrics = self.get("/metrics").await?.text().await?;
        let usage = metrics
            .lines()
            .find(|line| line.starts_with("charts_storage_bytes "))
            .ok_or("no charts_storage_bytes")?;
        Ok((index, usage.to_owned()))
    }

    /// Sends an upload whose framing headers the caller controls and returns
    /// the raw response. `truncated` closes the write half after `body`.
    async fn raw_upload(
        &self,
        framing: &str,
        body: &[u8],
        truncated: bool,
    ) -> Result<String, std::io::Error> {
        let mut tcp = TcpStream::connect(self.addr).await?;
        let auth = BASE64_STANDARD.encode("ci:pass");
        let head = format!(
            "POST /api/charts HTTP/1.1\r\nHost: charts\r\nAuthorization: Basic {auth}\r\n\
             {framing}\r\nConnection: close\r\n\r\n"
        );
        tcp.write_all(head.as_bytes()).await?;
        tcp.write_all(body).await?;
        if truncated {
            tcp.shutdown().await?;
        }
        let mut response = String::new();
        tcp.read_to_string(&mut response).await?;
        Ok(response)
    }

    /// Every file under `blobs/` and `staging/`.
    fn files(&self) -> Result<Vec<String>, std::io::Error> {
        let mut names = Vec::new();
        for dir in ["blobs", "staging"] {
            for entry in std::fs::read_dir(self.data_dir.join(dir))? {
                names.push(format!("{dir}/{}", entry?.file_name().to_string_lossy()));
            }
        }
        names.sort();
        Ok(names)
    }
}

/// A Flags evaluation server that answers with `status` and `body` after `delay`.
async fn flags_stub(
    status: AxumStatus,
    body: Value,
    delay: Duration,
) -> Result<QuotaEnforcement, Box<dyn Error>> {
    let app = Router::new().route(
        "/v1/evaluate",
        post(move |Json(request): Json<Value>| async move {
            let expected = json!({ "deployment": "charts/prod", "key": ENFORCEMENT_FLAG_KEY });
            if request != expected {
                return AxumStatus::UNPROCESSABLE_ENTITY.into_response();
            }
            tokio::time::sleep(delay).await;
            (status, Json(body)).into_response()
        }),
    );
    let url = format!("http://{}", serve(app).await?);
    Ok(QuotaEnforcement::from_bootstrap(
        Some("flags"),
        Some(&url),
        Some("charts/prod"),
    )?)
}

#[tokio::test]
async fn refuses_an_over_quota_upload_whole_and_keeps_every_stored_chart() -> TestResult {
    let (first, parsed) = chart("demo", "1.0.0")?;
    let (second, _) = chart("demo", "2.0.0")?;
    // Room for the first archive exactly: filling the quota is allowed.
    let quota = parsed.size_bytes;
    let enforcement =
        flags_stub(AxumStatus::OK, json!({ "enabled": true }), Duration::ZERO).await?;
    let charts = Charts::start(quota, enforcement).await?;
    assert_eq!(charts.upload(&first).await?.0, StatusCode::CREATED);

    let before = charts.index_and_usage().await?;
    assert_eq!(before.1, format!("charts_storage_bytes {quota}"));

    let (status, body) = charts.upload(&second).await?;
    assert_eq!(status, StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(body["code"], "quota_exceeded");
    assert_eq!(body["usedBytes"], quota);
    assert_eq!(body["quotaBytes"], quota);
    assert_eq!(body["uploadBytes"], second.len());
    let message = body["error"].as_str().unwrap_or_default();
    println!("HTTP {status}\n{body:#}");
    assert!(message.contains("demo@2.0.0"), "{message}");
    assert!(message.contains(ENFORCEMENT_FLAG_KEY), "{message}");
    assert!(
        message.contains("rerun the newest main pipeline"),
        "{message}"
    );

    assert_eq!(charts.files()?, ["blobs/demo-1.0.0.tgz"]);
    let missing = charts.get("/api/charts/demo/2.0.0").await?;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    let kept = charts.get("/charts/demo-1.0.0.tgz").await?;
    assert_eq!(kept.bytes().await?.as_ref(), first.as_slice());

    // Re-uploading a stored version adds nothing, so a full quota does not
    // change its answer: idempotent for the same bytes, a conflict otherwise.
    assert_eq!(charts.upload(&first).await?.0, StatusCode::OK);
    let changed = build_chart_tgz("demo", "1.0.0", "1.0.0", "changed", None, "a: 2\n")?;
    assert_eq!(charts.upload(&changed).await?.0, StatusCode::CONFLICT);

    let metrics = charts.get("/metrics").await?.text().await?;
    assert!(
        metrics.contains("charts_over_quota_uploads_total{decision=\"rejected\"} 1"),
        "{metrics}"
    );

    // A restart rebuilds both from disk: the refusal left nothing behind.
    assert_eq!(charts.index_and_usage().await?, before);
    let restarted = Charts::open(charts.temp, quota, QuotaEnforcement::Fixed(true)).await?;
    assert_eq!(restarted.index_and_usage().await?, before);
    assert_eq!(restarted.files()?, ["blobs/demo-1.0.0.tgz"]);
    Ok(())
}

#[tokio::test]
async fn exports_every_decision_at_zero_before_any_upload() -> TestResult {
    let charts = Charts::start(1, QuotaEnforcement::Fixed(true)).await?;
    let metrics = charts.get("/metrics").await?.text().await?;
    for decision in [
        "rejected",
        "accepted_enforcement_off",
        "accepted_flag_unavailable",
    ] {
        let expected = format!("charts_over_quota_uploads_total{{decision=\"{decision}\"}} 0\n");
        assert!(metrics.contains(&expected), "{metrics}");
    }
    assert!(metrics.contains("\ncharts_quota_flag_last_read_timestamp_seconds 0\n"));
    Ok(())
}

#[tokio::test]
async fn reports_the_flag_and_whether_it_is_readable_without_an_upload() -> TestResult {
    let healthy = Arc::new(AtomicBool::new(false));
    let answers = Arc::clone(&healthy);
    let flags = Router::new().route(
        "/v1/evaluate",
        post(move || async move {
            if answers.load(Ordering::Relaxed) {
                Json(json!({ "enabled": true })).into_response()
            } else {
                AxumStatus::SERVICE_UNAVAILABLE.into_response()
            }
        }),
    );
    let enforcement = QuotaEnforcement::from_bootstrap(
        Some("flags"),
        Some(&format!("http://{}", serve(flags).await?)),
        Some("charts/prod"),
    )?;
    let charts = Charts::start(1, enforcement.clone()).await?;
    let gate = QuotaGate::new(1, enforcement, charts.metrics.clone());
    let watch = tokio::spawn(gate.watch_flag(Duration::from_millis(20)));

    for readable in [false, true, false] {
        healthy.store(readable, Ordering::Relaxed);
        let value = u8::from(readable);
        let expected = [
            format!("\ncharts_quota_flag_readable {value}\n"),
            format!("\ncharts_quota_enforcement_enabled {value}\n"),
        ];
        let started = Instant::now();
        loop {
            let metrics = charts.get("/metrics").await?.text().await?;
            if expected.iter().all(|line| metrics.contains(line)) {
                break;
            }
            assert!(started.elapsed() < Duration::from_secs(10), "{metrics}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
    // A failed read keeps the time of the last successful one.
    let metrics = charts.get("/metrics").await?.text().await?;
    let last_read = metrics
        .lines()
        .find_map(|line| line.strip_prefix("charts_quota_flag_last_read_timestamp_seconds "))
        .ok_or("no last read time")?;
    assert!(last_read.parse::<u64>()? > 1_700_000_000, "{last_read}");
    watch.abort();
    Ok(())
}

#[tokio::test]
async fn accepts_over_quota_uploads_when_the_flag_is_off_or_unreadable() -> TestResult {
    let ok = AxumStatus::OK;
    let hang = Duration::from_secs(60);
    for (label, decision, enforcement) in [
        (
            "off",
            "accepted_enforcement_off",
            flags_stub(ok, json!({ "enabled": false }), Duration::ZERO).await?,
        ),
        (
            "missing flag",
            "accepted_flag_unavailable",
            flags_stub(
                AxumStatus::NOT_FOUND,
                json!({ "error": "FLAG_NOT_FOUND" }),
                Duration::ZERO,
            )
            .await?,
        ),
        (
            "malformed answer",
            "accepted_flag_unavailable",
            flags_stub(ok, json!({ "enabled": "yes" }), Duration::ZERO).await?,
        ),
        (
            "hanging server",
            "accepted_flag_unavailable",
            flags_stub(ok, json!({ "enabled": true }), hang).await?,
        ),
    ] {
        let charts = Charts::start(1, enforcement).await?;
        let started = Instant::now();
        let (status, _) = charts.upload(&chart("demo", "1.0.0")?.0).await?;
        assert_eq!(status, StatusCode::CREATED, "{label}");
        assert!(started.elapsed() < Duration::from_secs(10), "{label}");
        let metrics = charts.get("/metrics").await?.text().await?;
        let expected = format!("charts_over_quota_uploads_total{{decision=\"{decision}\"}} 1");
        assert!(metrics.contains(&expected), "{label}: {metrics}");
    }
    Ok(())
}

#[tokio::test]
async fn measures_received_bytes_not_the_declared_size() -> TestResult {
    let (archive, parsed) = chart("demo", "1.0.0")?;
    let charts = Charts::start(parsed.size_bytes - 1, QuotaEnforcement::Fixed(true)).await?;

    // No declared size.
    let mut chunked = format!("{:x}\r\n", archive.len()).into_bytes();
    chunked.extend_from_slice(&archive);
    chunked.extend_from_slice(b"\r\n0\r\n\r\n");
    let response = charts
        .raw_upload("Transfer-Encoding: chunked", &chunked, false)
        .await?;
    assert!(response.starts_with("HTTP/1.1 507 "), "{response}");

    // Declared too small: only the declared bytes are read, a broken archive.
    let response = charts
        .raw_upload("Content-Length: 10", &archive[..10], false)
        .await?;
    assert!(response.starts_with("HTTP/1.1 400 "), "{response}");

    // Declared too large: the client stops before the promised bytes, and may
    // be gone before any answer. There is room for this one, had it arrived.
    let roomy = Charts::start(u64::MAX, QuotaEnforcement::Fixed(true)).await?;
    let framing = format!("Content-Length: {}", archive.len() + 1);
    let response = roomy.raw_upload(&framing, &archive, true).await?;
    assert!(
        response.is_empty() || response.starts_with("HTTP/1.1 400 "),
        "{response}"
    );

    assert_eq!(charts.files()?, Vec::<String>::new());
    assert_eq!(roomy.files()?, Vec::<String>::new());
    Ok(())
}

/// A connection that breaks mid-body.
struct BrokenBody;

impl AsyncRead for BrokenBody {
    fn poll_read(
        self: Pin<&mut Self>,
        _: &mut Context<'_>,
        _: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Poll::Ready(Err(std::io::ErrorKind::ConnectionReset.into()))
    }
}

#[tokio::test]
async fn an_interrupted_body_is_not_reported_as_oversized() -> TestResult {
    let charts = Charts::start(u64::MAX, QuotaEnforcement::Fixed(true)).await?;
    let auth = BASE64_STANDARD.encode("ci:pass");
    let request = Request::post("/api/charts")
        .header("authorization", format!("Basic {auth}"))
        .body(Body::from_stream(ReaderStream::new(BrokenBody)))?;
    let response = charts.router.clone().oneshot(request).await?;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(charts.files()?, Vec::<String>::new());
    Ok(())
}

/// Two servers share the data directory during a rollout. Together they must
/// not store more than the quota.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_uploads_from_two_servers_never_pass_the_quota() -> TestResult {
    const UPLOADS: usize = 12;
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let archives = (0..UPLOADS)
        .map(|patch| chart("race", &format!("1.0.{}", 10 + patch)))
        .collect::<Result<Vec<_>, _>>()?;
    let largest = archives.iter().map(|(_, parsed)| parsed.size_bytes).max();
    // Room for five of any of them, never six.
    let quota = largest.unwrap_or_default() * 5 + 1;
    let open = || -> Result<ChartStore, AppError> {
        ChartStore::open(&data_dir, QuotaGate::enforcing(quota))
    };
    let servers = [open()?, open()?];

    let mut tasks = Vec::new();
    for (index, (archive, parsed)) in archives.into_iter().enumerate() {
        let store = servers[index % 2].clone();
        tasks.push(tokio::spawn(async move {
            store.store_chart(&parsed, &archive).await
        }));
    }
    let mut created = 0;
    for task in tasks {
        match task.await? {
            Ok(UploadOutcome::Created) => created += 1,
            Err(AppError::QuotaExceeded(_)) => {}
            other => return Err(format!("unexpected outcome {other:?}").into()),
        }
    }
    assert_eq!(created, 5);
    let stored = u64::try_from(servers[0].stats()?.total_bytes)?;
    assert!(stored <= quota, "{stored} > {quota}");
    assert_eq!(std::fs::read_dir(data_dir.join("blobs"))?.count(), 5);
    assert_eq!(std::fs::read_dir(data_dir.join("staging"))?.count(), 0);
    Ok(())
}
