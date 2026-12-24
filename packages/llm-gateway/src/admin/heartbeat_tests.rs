use super::tests::{test_admin_config, test_catalog};
use super::write_tests::{Admin, TestResult};
use super::*;
use crate::db::MemoryStore;
use serde_json::Value;
use tower::ServiceExt;

/// Every workstation holds this token, so it must open nothing but its own route.
#[tokio::test]
async fn the_heartbeat_token_opens_no_admin_route() -> TestResult {
    let admin = Admin::new()?;
    for (verb, path) in [
        ("GET", "/keys"),
        ("POST", "/keys"),
        ("PATCH", "/keys/k"),
        ("DELETE", "/keys/k"),
        ("POST", "/keys/k/toggle"),
        ("POST", "/keys/k/rotate"),
        ("GET", "/budgets"),
        ("POST", "/budgets"),
        ("DELETE", "/budgets/b"),
        ("GET", "/shared-budgets"),
        ("POST", "/shared-budgets"),
        ("DELETE", "/shared-budgets/b"),
        ("GET", "/aliases"),
        ("POST", "/aliases"),
        ("DELETE", "/aliases/a"),
        ("GET", "/kill-switches"),
        ("POST", "/kill-switches"),
        ("DELETE", "/kill-switches/k"),
        ("GET", "/connect-passthrough"),
        ("PUT", "/connect-passthrough"),
        ("DELETE", "/connect-passthrough/h"),
        ("GET", "/audit-log"),
        ("GET", "/quotas"),
        ("POST", "/quotas"),
        ("GET", "/priorities"),
        ("POST", "/priorities"),
        ("GET", "/traces"),
        ("GET", "/traces/t"),
        ("POST", "/traces/import"),
        ("GET", "/sessions"),
        ("GET", "/sessions/s/turns"),
        ("GET", "/facets"),
        ("GET", "/catalog"),
        ("GET", "/finance/summary"),
        ("GET", "/finance/daily"),
        ("GET", "/finance/plans"),
        ("PATCH", "/finance/plans/p"),
        ("GET", "/finance/grants"),
        ("POST", "/finance/grants"),
        ("DELETE", "/finance/grants/g"),
        ("POST", "/finance/backfill"),
        ("GET", "/fleet/parity"),
        ("GET", "/spend"),
        ("GET", "/spend/daily"),
        ("GET", "/usage/sessions"),
        ("POST", "/anthropic-batches/reconcile"),
        ("GET", "/anthropic-batches/unresolved"),
        ("POST", "/anthropic-batches/unresolved/b/recover"),
    ] {
        let uri = format!("/admin/v1{path}");
        let (status, _, _) = admin
            .request(verb, &uri, "test-fleet-heartbeat", Value::Null)
            .await?;
        assert_eq!(status, 401, "{verb} {path}");
    }
    // Nor does it buy model calls.
    let mut headers = http::HeaderMap::new();
    headers.insert("authorization", "Bearer test-fleet-heartbeat".parse()?);
    assert!(
        auth::authenticate_virtual_key(admin.store.as_ref(), &headers)
            .await
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn without_a_heartbeat_token_only_heartbeats_are_refused() -> TestResult {
    let mut config = test_admin_config();
    config.fleet_heartbeat_token = None;
    let store = Arc::new(MemoryStore::new());
    let app = router(Arc::new(AdminState::new(
        Arc::new(config),
        store.clone(),
        store,
        test_catalog()?,
    )));
    for (verb, url, token, expected) in [
        ("GET", "/readyz", "", StatusCode::OK),
        (
            "GET",
            "/admin/v1/keys",
            "super-secret-admin",
            StatusCode::OK,
        ),
        (
            "POST",
            "/internal/v1/fleet/heartbeat",
            "",
            StatusCode::UNAUTHORIZED,
        ),
        (
            "POST",
            "/internal/v1/fleet/heartbeat",
            "test-fleet-heartbeat",
            StatusCode::UNAUTHORIZED,
        ),
    ] {
        let request = axum::http::Request::builder()
            .method(verb)
            .uri(url)
            .header("authorization", format!("Bearer {token}"))
            .body(axum::body::Body::empty())?;
        let response = app.clone().oneshot(request).await?;
        assert_eq!(response.status(), expected, "{verb} {url} {token}");
    }
    Ok(())
}

#[tokio::test]
async fn heartbeats_are_limited_in_size() -> TestResult {
    let admin = Admin::new()?;
    let beat = |host: usize, version: usize, clis: usize, cli: usize| {
        json!({
            "host": "h".repeat(host), "toolkit_version": "1".repeat(version),
            "proxy_enabled": true, "ca_not_after": null,
            "installed_clis": vec!["c".repeat(cli); clis],
        })
    };
    let send = async |body| {
        let url = "/internal/v1/fleet/heartbeat";
        admin
            .request("POST", url, "test-fleet-heartbeat", body)
            .await
    };
    for (body, expected) in [
        // This store cannot record it, so an accepted heartbeat fails later.
        (beat(200, 200, 50, 200), 500),
        (beat(201, 1, 0, 0), 400),
        (beat(0, 1, 0, 0), 400),
        (beat(1, 201, 0, 0), 400),
        (beat(1, 1, 51, 1), 400),
        (beat(1, 1, 1, 201), 400),
        (beat(1, 1, 1, 17_000), 413),
    ] {
        let (status, _, reply) = send(body).await?;
        assert_eq!(status, expected, "{reply}");
    }
    Ok(())
}
