use super::{TestResult, TestServer};
use ci_cache::smoke;
use tempfile::TempDir;

pub(super) const SPA_INDEX: &str = r#"<!doctype html><html><head>
<meta name="ci-cache-release" content="__CI_CACHE_RELEASE__" />
</head><body><div id="root"></div><script type="module" src="/assets/app-demo123.js"></script></body></html>"#;

#[tokio::test]
async fn spa_release_is_rendered_on_index_and_fallback_only() -> TestResult {
    let server = TestServer::start_with(|_| {}).await?;
    let client = reqwest::Client::builder().no_proxy().build()?;
    let get = |path: &str| client.get(format!("{}{path}", server.base_url)).send();
    for path in [
        "/",
        "/index.html?reload",
        "/INDEX.HTML",
        "/cache-stats/history",
    ] {
        let response = get(path).await?;
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["cache-control"], "no-cache");
        assert_eq!(
            response.headers()["content-type"],
            "text/html; charset=utf-8"
        );
        assert_eq!(
            response.text().await?,
            SPA_INDEX.replace("__CI_CACHE_RELEASE__", "v1.2_3+4-rc")
        );
    }
    let asset = get("/assets/app-demo123.js").await?;
    assert_eq!(asset.status(), 200);
    assert_eq!(
        asset.headers()["cache-control"],
        "public, max-age=31536000, immutable"
    );
    assert_eq!(asset.text().await?, "console.log('ci-cache');");
    for path in ["/assets/missing.js", "/api/missing"] {
        assert_eq!(get(path).await?.status(), 404);
    }
    server.stop().await;
    Ok(())
}

#[tokio::test]
async fn spa_release_rejects_broken_templates_without_leaking_the_marker() -> TestResult {
    let server = TestServer::start_with(|_| {}).await?;
    let client = reqwest::Client::builder().no_proxy().build()?;
    let index = server.state.config.static_dir.join("index.html");
    for broken in [
        "<html></html>".to_owned(),
        SPA_INDEX.replace("ci-cache-release", "wrong-name"),
        SPA_INDEX.repeat(2),
        format!("{SPA_INDEX}__CI_CACHE_RELEASE__"),
        format!(r#"{SPA_INDEX}<meta name="ci-cache-release" content="stale" />"#),
    ] {
        std::fs::write(&index, broken)?;
        for path in ["/", "/index.html"] {
            let response = client
                .get(format!("{}{path}", server.base_url))
                .send()
                .await?;
            assert_eq!(response.status(), 500);
            assert!(!response.text().await?.contains("__CI_CACHE_RELEASE__"));
        }
    }
    server.stop().await;
    Ok(())
}

#[tokio::test]
async fn smoke_self_test_passes_against_built_assets() -> TestResult {
    let temp = TempDir::new()?;
    let static_dir = temp.path().join("client");
    std::fs::create_dir_all(static_dir.join("assets"))?;
    std::fs::write(static_dir.join("index.html"), SPA_INDEX)?;
    std::fs::write(
        static_dir.join("assets/app-demo123.js"),
        "console.log('smoke');",
    )?;

    smoke::run_smoke(Some(static_dir)).await?;
    Ok(())
}
