//! Guarded chart yank auth, dry-run default, and fail-closed Delivery/Argo reference checks.

mod common;

use std::error::Error;
use std::time::Duration;

use axum::Router;
use axum::http::StatusCode as AxumStatus;
use axum::routing::get;
use charts::auth::YankToken;
use charts::yank::{ActiveReference, ReferenceCheckEndpoint, ReferenceChecker, YankResponse};
use common::{YankTestServer, mock_ref_endpoint};
use reqwest::{Client, StatusCode, header};
use serde_json::{Value, json};
use tokio::net::TcpListener;

type TestResult = Result<(), Box<dyn Error>>;

#[tokio::test]
async fn yank_requires_separate_credential_and_fails_closed_when_unconfigured() -> TestResult {
    let clean_url = mock_ref_endpoint(None, |_, _| {
        (AxumStatus::OK, json!({ "referenced": false }))
    })
    .await?;
    let checker = ReferenceChecker::from_endpoints(vec![ReferenceCheckEndpoint::new(
        "delivery", clean_url, None,
    )]);

    let disabled = YankTestServer::start(None, checker.clone()).await?;
    disabled.upload("demo", "1.0.0").await?;
    let resp = Client::new()
        .post(format!("{}/api/charts/demo/1.0.0/yank", disabled.base_url))
        .bearer_auth("any-token")
        .send()
        .await?;
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);

    let server = YankTestServer::start(Some(YankToken::new("yank-only-secret")), checker).await?;
    server.upload("demo", "1.0.0").await?;
    let client = Client::new();
    let yank_url = format!("{}/api/charts/demo/1.0.0/yank", server.base_url);

    let missing = client.post(&yank_url).send().await?;
    assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        missing
            .headers()
            .get(header::WWW_AUTHENTICATE)
            .and_then(|v| v.to_str().ok()),
        Some("Bearer realm=\"charts-yank\"")
    );

    let basic = client
        .post(&yank_url)
        .basic_auth("ci-publisher", Some("upload-secret"))
        .send()
        .await?;
    assert_eq!(basic.status(), StatusCode::FORBIDDEN);

    let wrong = client
        .post(&yank_url)
        .bearer_auth("upload-secret")
        .send()
        .await?;
    assert_eq!(wrong.status(), StatusCode::FORBIDDEN);

    let ok = client
        .post(&yank_url)
        .bearer_auth("yank-only-secret")
        .send()
        .await?;
    assert_eq!(ok.status(), StatusCode::OK);
    let body: YankResponse = ok.json().await?;
    assert!(body.dry_run && !body.yanked && body.would_yank);
    Ok(())
}

#[tokio::test]
async fn yank_fails_closed_when_reference_checker_is_unconfigured_or_errors() -> TestResult {
    let client = Client::new();

    let unconfigured = YankTestServer::start(
        Some(YankToken::new("yank-secret")),
        ReferenceChecker::unconfigured(),
    )
    .await?;
    unconfigured.upload("demo", "1.0.0").await?;
    let resp = client
        .post(format!(
            "{}/api/charts/demo/1.0.0/yank",
            unconfigured.base_url
        ))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false }))
        .send()
        .await?;
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);

    let failing_url = mock_ref_endpoint(None, |_, _| {
        (
            AxumStatus::INTERNAL_SERVER_ERROR,
            json!({ "error": "db down" }),
        )
    })
    .await?;
    let failing = YankTestServer::start(
        Some(YankToken::new("yank-secret")),
        ReferenceChecker::from_endpoints(vec![ReferenceCheckEndpoint::new(
            "delivery",
            failing_url,
            None,
        )]),
    )
    .await?;
    failing.upload("demo", "1.0.0").await?;
    let resp_500 = client
        .post(format!("{}/api/charts/demo/1.0.0/yank", failing.base_url))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false, "force": true }))
        .send()
        .await?;
    assert_eq!(resp_500.status(), StatusCode::SERVICE_UNAVAILABLE);

    let hang_app = Router::new().route(
        "/refs",
        get(|| async {
            std::future::pending::<()>().await;
            axum::Json(json!({ "referenced": false }))
        }),
    );
    let hang_listener = TcpListener::bind("127.0.0.1:0").await?;
    let hang_addr = hang_listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(hang_listener, hang_app).await;
    });
    let hang_checker = ReferenceChecker::from_endpoints(vec![ReferenceCheckEndpoint::new(
        "argo",
        format!("http://{hang_addr}/refs"),
        None,
    )])
    .with_timeout(Duration::from_millis(150));
    let hang_server =
        YankTestServer::start(Some(YankToken::new("yank-secret")), hang_checker).await?;
    hang_server.upload("demo", "1.0.0").await?;
    let resp_timeout = client
        .post(format!(
            "{}/api/charts/demo/1.0.0/yank",
            hang_server.base_url
        ))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false }))
        .send()
        .await?;
    assert_eq!(resp_timeout.status(), StatusCode::SERVICE_UNAVAILABLE);

    let index_text = client
        .get(format!("{}/index.yaml", hang_server.base_url))
        .send()
        .await?
        .text()
        .await?;
    assert!(index_text.contains("demo"));
    Ok(())
}

#[tokio::test]
async fn yank_defaults_to_dry_run_and_refuses_active_delivery_or_argo_references() -> TestResult {
    let delivery_url = mock_ref_endpoint(Some("delivery-tok"), |chart, version| {
        if chart == "demo" && version == "2.0.0" {
            (
                AxumStatus::OK,
                json!({ "referenced": true, "references": ["prod/demo-release"] }),
            )
        } else {
            (
                AxumStatus::OK,
                json!({ "referenced": false, "references": [] }),
            )
        }
    })
    .await?;
    let argo_url = mock_ref_endpoint(Some("argo-tok"), |chart, version| {
        if chart == "demo" && version == "1.0.0" {
            (
                AxumStatus::OK,
                json!({
                    "referenced": true,
                    "references": [{ "source": "argo", "target": "argocd/demo-app" }]
                }),
            )
        } else {
            (
                AxumStatus::OK,
                json!({ "referenced": false, "references": [] }),
            )
        }
    })
    .await?;

    let checker = ReferenceChecker::from_endpoints(vec![
        ReferenceCheckEndpoint::new("delivery", delivery_url, Some("delivery-tok".to_owned())),
        ReferenceCheckEndpoint::new("argo", argo_url, Some("argo-tok".to_owned())),
    ]);
    let server = YankTestServer::start(Some(YankToken::new("yank-secret")), checker).await?;
    server.upload("demo", "1.0.0").await?;
    server.upload("demo", "2.0.0").await?;
    let client = Client::new();

    let dry: YankResponse = client
        .post(format!("{}/api/charts/demo/2.0.0/yank", server.base_url))
        .bearer_auth("yank-secret")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(dry.dry_run && !dry.yanked && !dry.would_yank && dry.blocked && dry.archive_preserved);
    assert_eq!(
        dry.active_references,
        vec![ActiveReference {
            source: "delivery".to_owned(),
            target: "prod/demo-release".to_owned(),
        }]
    );

    let refused_delivery = client
        .post(format!("{}/api/charts/demo/2.0.0/yank", server.base_url))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false }))
        .send()
        .await?;
    assert_eq!(refused_delivery.status(), StatusCode::CONFLICT);
    let refused_json: Value = refused_delivery.json().await?;
    assert_eq!(refused_json["code"], "chart_referenced");
    assert_eq!(refused_json["activeReferences"][0]["source"], "delivery");

    let refused_argo = client
        .post(format!("{}/api/charts/demo/1.0.0/yank", server.base_url))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false }))
        .send()
        .await?;
    assert_eq!(refused_argo.status(), StatusCode::CONFLICT);
    let argo_json: Value = refused_argo.json().await?;
    assert_eq!(argo_json["code"], "chart_referenced");
    assert_eq!(argo_json["activeReferences"][0]["source"], "argo");

    let forced: YankResponse = client
        .post(format!("{}/api/charts/demo/2.0.0/yank", server.base_url))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false, "force": true, "reason": "emergency yank" }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(forced.yanked && forced.archive_preserved && forced.active_references.len() == 1);
    assert!(server.data_dir.join("blobs/demo-2.0.0.tgz").is_file());
    Ok(())
}
