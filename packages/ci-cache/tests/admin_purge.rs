use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use ci_cache::config::Config;
use ci_cache::purge::MAX_PURGE_BATCH_SIZE;
use ci_cache::{AppState, build_router};
use tempfile::TempDir;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const TURBO_TOKEN: &str = "test-admin-turbo-token";

struct PurgeFixture {
    base_url: String,
    state: Arc<AppState>,
    _temp: TempDir,
    stop_tx: tokio::sync::watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl PurgeFixture {
    async fn start() -> Result<Self, Box<dyn std::error::Error>> {
        let temp = TempDir::new()?;
        let mut cfg = Config::from_env()?;
        cfg.host = IpAddr::V4(Ipv4Addr::LOCALHOST);
        cfg.port = 0;
        cfg.data_dir = temp.path().join("data");
        cfg.static_dir = temp.path().join("static");
        cfg.turbo_token = Some(TURBO_TOKEN.to_owned());
        cfg.gradle_write_password = Some("gradle-write-pw".to_owned());
        cfg.gradle_read_password = Some("gradle-read-pw".to_owned());

        let state = Arc::new(AppState::new(cfg)?);
        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
        let base_url = format!("http://{}", listener.local_addr()?);
        let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
        let app = build_router(Arc::clone(&state));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = stop_rx.changed().await;
                })
                .await;
        });

        Ok(Self {
            base_url,
            state,
            _temp: temp,
            stop_tx,
            task,
        })
    }

    async fn shutdown(self) {
        let _ = self.stop_tx.send(true);
        let _ = tokio::time::timeout(std::time::Duration::from_millis(500), self.task).await;
    }
}

async fn seed_turbo_and_gradle(
    client: &reqwest::Client,
    base_url: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    for (hash, payload) in [
        ("hash_a", b"payload-aaa".as_slice()),
        ("hash_b", b"payload-bbbbbb".as_slice()),
        ("hash_c", b"payload-ccccccccc".as_slice()),
    ] {
        let resp = client
            .put(format!("{base_url}/v8/artifacts/{hash}?slug=monorepo"))
            .bearer_auth(TURBO_TOKEN)
            .body(payload.to_vec())
            .send()
            .await?;
        assert_eq!(resp.status().as_u16(), 202);
    }

    let gradle_resp = client
        .put(format!("{base_url}/cache/gradle-key-1"))
        .basic_auth("ci-main", Some("gradle-write-pw"))
        .body(b"gradle-artifact-bytes".to_vec())
        .send()
        .await?;
    assert_eq!(gradle_resp.status().as_u16(), 201);
    Ok(())
}

#[tokio::test]
async fn admin_purge_requires_bearer_auth() -> TestResult {
    let server = PurgeFixture::start().await?;
    let client = reqwest::Client::builder().no_proxy().build()?;
    let url = format!("{}/api/admin/purge", server.base_url);

    let missing_auth = client
        .post(&url)
        .json(&serde_json::json!({ "namespace": "turbo:monorepo" }))
        .send()
        .await?;
    assert_eq!(missing_auth.status().as_u16(), 401);

    let wrong_auth = client
        .post(&url)
        .bearer_auth("wrong-token")
        .json(&serde_json::json!({ "namespace": "turbo:monorepo" }))
        .send()
        .await?;
    assert_eq!(wrong_auth.status().as_u16(), 401);

    server.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn admin_purge_rejects_missing_wildcard_and_invalid_requests() -> TestResult {
    let server = PurgeFixture::start().await?;
    let client = reqwest::Client::builder().no_proxy().build()?;
    let url = format!("{}/api/admin/purge", server.base_url);

    let invalid_payloads = [
        serde_json::json!({}),
        serde_json::json!({ "namespace": "" }),
        serde_json::json!({ "namespace": "   " }),
        serde_json::json!({ "namespace": "*" }),
        serde_json::json!({ "namespace": "turbo:*" }),
        serde_json::json!({ "namespace": "turbo:?" }),
        serde_json::json!({ "namespace": "all" }),
        serde_json::json!({ "namespace": "ALL" }),
        serde_json::json!({ "namespace": "../etc" }),
        serde_json::json!({ "namespace": "turbo:monorepo", "batchSize": 0 }),
        serde_json::json!({ "namespace": "turbo:monorepo", "dry_run": false }),
    ];

    for payload in invalid_payloads {
        let resp = client
            .post(&url)
            .bearer_auth(TURBO_TOKEN)
            .json(&payload)
            .send()
            .await?;
        assert_eq!(
            resp.status().as_u16(),
            400,
            "expected 400 for payload {payload}"
        );
    }

    server.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn admin_purge_defaults_to_dry_run_and_requires_confirmation() -> TestResult {
    let server = PurgeFixture::start().await?;
    let client = reqwest::Client::builder().no_proxy().build()?;
    seed_turbo_and_gradle(&client, &server.base_url).await?;
    let url = format!("{}/api/admin/purge", server.base_url);

    // Omitting dryRun defaults to true, writes nothing to SQLite, and deletes zero blobs.
    let commits_before = server.state.store.writer_commit_count();
    let dry_resp = client
        .post(&url)
        .bearer_auth(TURBO_TOKEN)
        .json(&serde_json::json!({
            "namespace": "turbo:monorepo",
            "batchSize": 2
        }))
        .send()
        .await?;
    assert_eq!(dry_resp.status().as_u16(), 200);
    let dry_body: serde_json::Value = dry_resp.json().await?;
    assert_eq!(dry_body["namespace"], "turbo:monorepo");
    assert_eq!(dry_body["dryRun"], true);
    assert_eq!(dry_body["batchSize"], 2);
    assert_eq!(dry_body["matchedEntries"], 3);
    assert_eq!(dry_body["matchedBytes"], 11 + 14 + 17);
    assert_eq!(dry_body["deletedEntries"], 0);
    assert_eq!(dry_body["deletedBytes"], 0);
    assert_eq!(dry_body["remainingEntries"], 3);
    assert_eq!(dry_body["hasMore"], true);
    assert_eq!(dry_body["sampleKeys"].as_array().map(Vec::len), Some(2));
    assert_eq!(server.state.store.writer_commit_count(), commits_before);

    // dryRun: false without confirmNamespace is rejected with 400.
    let no_confirm = client
        .post(&url)
        .bearer_auth(TURBO_TOKEN)
        .json(&serde_json::json!({
            "namespace": "turbo:monorepo",
            "dryRun": false
        }))
        .send()
        .await?;
    assert_eq!(no_confirm.status().as_u16(), 400);

    // dryRun: false with mismatched confirmNamespace is rejected with 400.
    let wrong_confirm = client
        .post(&url)
        .bearer_auth(TURBO_TOKEN)
        .json(&serde_json::json!({
            "namespace": "turbo:monorepo",
            "dryRun": false,
            "confirmNamespace": "gradle:main"
        }))
        .send()
        .await?;
    assert_eq!(wrong_confirm.status().as_u16(), 400);

    // All seeded entries are still present on disk.
    for hash in ["hash_a", "hash_b", "hash_c"] {
        assert!(
            server
                .state
                .store
                .blob_path("turbo:monorepo", hash)
                .exists()
        );
    }

    server.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn admin_purge_deletes_bounded_batches_in_target_namespace_only() -> TestResult {
    let server = PurgeFixture::start().await?;
    let client = reqwest::Client::builder().no_proxy().build()?;
    seed_turbo_and_gradle(&client, &server.base_url).await?;
    let url = format!("{}/api/admin/purge", server.base_url);

    // Batch 1: delete 2 of 3 entries in turbo:monorepo.
    let batch1 = client
        .post(&url)
        .bearer_auth(TURBO_TOKEN)
        .json(&serde_json::json!({
            "namespace": "turbo:monorepo",
            "dryRun": false,
            "confirmNamespace": "turbo:monorepo",
            "batchSize": 2
        }))
        .send()
        .await?;
    assert_eq!(batch1.status().as_u16(), 200);
    let body1: serde_json::Value = batch1.json().await?;
    assert_eq!(body1["dryRun"], false);
    assert_eq!(body1["matchedEntries"], 3);
    assert_eq!(body1["deletedEntries"], 2);
    assert_eq!(body1["remainingEntries"], 1);
    assert_eq!(body1["hasMore"], true);
    assert_eq!(body1["sampleKeys"].as_array().map(Vec::len), Some(2));

    // Batch 2: delete the final entry in turbo:monorepo; oversized batchSize is capped.
    let batch2 = client
        .post(&url)
        .bearer_auth(TURBO_TOKEN)
        .json(&serde_json::json!({
            "namespace": "turbo:monorepo",
            "dryRun": false,
            "confirmNamespace": "turbo:monorepo",
            "batchSize": 99_999
        }))
        .send()
        .await?;
    assert_eq!(batch2.status().as_u16(), 200);
    let body2: serde_json::Value = batch2.json().await?;
    assert_eq!(body2["batchSize"], MAX_PURGE_BATCH_SIZE);
    assert_eq!(body2["matchedEntries"], 1);
    assert_eq!(body2["deletedEntries"], 1);
    assert_eq!(body2["remainingEntries"], 0);
    assert_eq!(body2["hasMore"], false);

    // All turbo:monorepo blobs are gone.
    for hash in ["hash_a", "hash_b", "hash_c"] {
        assert!(
            !server
                .state
                .store
                .blob_path("turbo:monorepo", hash)
                .exists()
        );
        let get_resp = client
            .get(format!(
                "{}/v8/artifacts/{hash}?slug=monorepo",
                server.base_url
            ))
            .bearer_auth(TURBO_TOKEN)
            .send()
            .await?;
        assert_eq!(get_resp.status().as_u16(), 404);
    }

    // Other namespace (gradle:main) is completely untouched.
    assert!(
        server
            .state
            .store
            .blob_path("gradle:main", "gradle-key-1")
            .exists()
    );
    let gradle_get = client
        .get(format!("{}/cache/gradle-key-1", server.base_url))
        .basic_auth("ci-pull-request", Some("gradle-read-pw"))
        .send()
        .await?;
    assert_eq!(gradle_get.status().as_u16(), 200);
    assert_eq!(gradle_get.bytes().await?.as_ref(), b"gradle-artifact-bytes");

    server.shutdown().await;
    Ok(())
}
