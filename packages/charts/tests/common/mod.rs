use std::error::Error;
use std::path::PathBuf;

use axum::Router;
use axum::extract::Query;
use axum::http::{HeaderMap, StatusCode as AxumStatus, header as axum_header};
use axum::response::IntoResponse as _;
use axum::routing::get;
use charts::archive::build_chart_tgz;
use charts::auth::{BasicAuthCredentials, YankToken};
use charts::metrics::AppMetrics;
use charts::quota::QuotaGate;
use charts::routes::{AppState, build_router};
use charts::storage::ChartStore;
use charts::yank::ReferenceChecker;
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;

pub struct YankTestServer {
    pub base_url: String,
    pub data_dir: PathBuf,
    _temp: TempDir,
}

impl YankTestServer {
    pub async fn start(
        yank_token: Option<YankToken>,
        reference_checker: ReferenceChecker,
    ) -> Result<Self, Box<dyn Error>> {
        let temp = TempDir::new()?;
        let data_dir = temp.path().join("data");
        let quota = 10 * 1024 * 1024;
        let store = ChartStore::open(&data_dir, QuotaGate::enforcing(quota))?;
        let router = build_router(AppState {
            store,
            metrics: AppMetrics::new(quota),
            basic_auth: Some(BasicAuthCredentials::new("ci-publisher", "upload-secret")),
            yank_token,
            reference_checker,
            static_dir: temp.path().join("client"),
        });
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Ok(Self {
            base_url: format!("http://{addr}"),
            data_dir,
            _temp: temp,
        })
    }

    pub async fn upload(&self, name: &str, version: &str) -> Result<Vec<u8>, Box<dyn Error>> {
        let tgz = build_chart_tgz(name, version, version, "yank test chart", None, "a: 1\n")?;
        let resp = Client::new()
            .post(format!("{}/api/charts", self.base_url))
            .basic_auth("ci-publisher", Some("upload-secret"))
            .body(tgz.clone())
            .send()
            .await?;
        assert_eq!(resp.status(), StatusCode::CREATED);
        Ok(tgz)
    }
}

#[derive(Deserialize)]
struct RefQuery {
    chart: String,
    version: String,
}

pub async fn mock_ref_endpoint(
    expected_token: Option<&'static str>,
    handler: impl Fn(&str, &str) -> (AxumStatus, Value) + Send + Sync + Clone + 'static,
) -> Result<String, std::io::Error> {
    let app = Router::new().route(
        "/refs",
        get(move |headers: HeaderMap, Query(q): Query<RefQuery>| {
            let handler = handler.clone();
            async move {
                if let Some(expected) = expected_token {
                    let expected_header = format!("Bearer {expected}");
                    let actual = headers
                        .get(axum_header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok());
                    if actual != Some(expected_header.as_str()) {
                        return (
                            AxumStatus::UNAUTHORIZED,
                            axum::Json(json!({ "error": "unauthorized" })),
                        )
                            .into_response();
                    }
                }
                let (status, body) = handler(&q.chart, &q.version);
                (status, axum::Json(body)).into_response()
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(format!("http://{addr}/refs"))
}
