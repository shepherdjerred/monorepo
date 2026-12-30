//! Guarded chart yank lifecycle: hides from index/listings while keeping the
//! `.tgz` archive on disk for direct rollback downloads, unyank, and schema migration.

mod common;

use std::collections::BTreeMap;
use std::error::Error;

use axum::http::StatusCode as AxumStatus;
use charts::archive::{build_chart_tgz, parse_chart_archive};
use charts::auth::YankToken;
use charts::index_yaml::{CatalogSummaryResponse, ChartReleaseView, HelmIndexDocument};
use charts::quota::QuotaGate;
use charts::storage::ChartStore;
use charts::yank::{ReferenceCheckEndpoint, ReferenceChecker, UnyankResponse, YankResponse};
use common::{YankTestServer, mock_ref_endpoint};
use reqwest::{Client, StatusCode, header};
use rusqlite::Connection;
use serde_json::json;
use tempfile::TempDir;

type TestResult = Result<(), Box<dyn Error>>;

#[tokio::test]
async fn yank_hides_from_index_and_listings_while_preserving_archive_and_rollback_download()
-> TestResult {
    let ref_url = mock_ref_endpoint(None, |_, _| {
        (
            AxumStatus::OK,
            json!({ "referenced": false, "references": [] }),
        )
    })
    .await?;
    let checker = ReferenceChecker::from_endpoints(vec![ReferenceCheckEndpoint::new(
        "reference-check",
        ref_url,
        None,
    )]);
    let server = YankTestServer::start(Some(YankToken::new("yank-secret")), checker).await?;
    let v1_bytes = server.upload("scout-beta", "2.0.0-100001").await?;
    let v2_bytes = server.upload("scout-beta", "2.0.0-100010").await?;
    let expected_total_bytes = (v1_bytes.len() + v2_bytes.len()) as u64;
    let client = Client::new();

    let etag_before = client
        .get(format!("{}/index.yaml", server.base_url))
        .send()
        .await?
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .ok_or("missing etag")?
        .to_owned();

    // Dry-run default `{}` does not mutate catalog
    let dry: YankResponse = client
        .post(format!(
            "{}/api/charts/scout-beta/2.0.0-100010/yank",
            server.base_url
        ))
        .bearer_auth("yank-secret")
        .json(&json!({}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(dry.dry_run && !dry.yanked && dry.would_yank);

    let unchanged = client
        .get(format!("{}/index.yaml", server.base_url))
        .header(header::IF_NONE_MATCH, &etag_before)
        .send()
        .await?;
    assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);

    // Live yank (`dryRun: false`)
    let live: YankResponse = client
        .post(format!(
            "{}/api/charts/scout-beta/2.0.0-100010/yank",
            server.base_url
        ))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false, "reason": "broken template" }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(!live.dry_run && live.yanked && !live.already_yanked && live.archive_preserved);
    assert_eq!(live.reason.as_deref(), Some("broken template"));
    assert!(live.yanked_at.is_some());

    // /index.yaml hides 2.0.0-100010, keeps 2.0.0-100001, and bumps ETag
    let index_after = client
        .get(format!("{}/index.yaml", server.base_url))
        .send()
        .await?;
    let etag_after = index_after
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .ok_or("missing etag")?
        .to_owned();
    assert_ne!(etag_before, etag_after);
    let parsed_index: HelmIndexDocument = serde_norway::from_str(&index_after.text().await?)?;
    let entries = parsed_index
        .entries
        .get("scout-beta")
        .ok_or("scout-beta missing")?;
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].version, "2.0.0-100001");

    // Default listings hide yanked version, while summary totalBytes still reflects disk usage
    let all_charts: BTreeMap<String, Vec<ChartReleaseView>> = client
        .get(format!("{}/api/charts", server.base_url))
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(all_charts["scout-beta"].len(), 1);

    let summary: CatalogSummaryResponse = client
        .get(format!("{}/api/summary", server.base_url))
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(summary.release_count, 1);
    assert_eq!(summary.total_bytes, expected_total_bytes);

    // Direct metadata lookup shows yanked status
    let meta: ChartReleaseView = client
        .get(format!(
            "{}/api/charts/scout-beta/2.0.0-100010",
            server.base_url
        ))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(meta.yanked, Some(true));
    assert_eq!(meta.yank_reason.as_deref(), Some("broken template"));

    // Archive file is preserved on disk AND direct rollback download works
    let blob_path = server.data_dir.join("blobs/scout-beta-2.0.0-100010.tgz");
    assert!(blob_path.is_file());
    assert_eq!(std::fs::read(&blob_path)?, v2_bytes);

    let rollback = client
        .get(format!(
            "{}/charts/scout-beta-2.0.0-100010.tgz",
            server.base_url
        ))
        .send()
        .await?;
    assert_eq!(rollback.status(), StatusCode::OK);
    assert_eq!(rollback.bytes().await?.as_ref(), v2_bytes.as_slice());

    // Re-uploading the exact same bytes is idempotent and does NOT silently unyank
    let reupload = client
        .post(format!("{}/api/charts", server.base_url))
        .basic_auth("ci-publisher", Some("upload-secret"))
        .body(v2_bytes.clone())
        .send()
        .await?;
    assert_eq!(reupload.status(), StatusCode::OK);
    let still_yanked: ChartReleaseView = client
        .get(format!(
            "{}/api/charts/scout-beta/2.0.0-100010",
            server.base_url
        ))
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(still_yanked.yanked, Some(true));

    // Re-yanking is idempotent
    let repeat_yank: YankResponse = client
        .post(format!(
            "{}/api/charts/scout-beta/2.0.0-100010/yank",
            server.base_url
        ))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(repeat_yank.already_yanked);

    // Unyank dry-run leaves version yanked; live unyank restores it
    let unyank_dry: UnyankResponse = client
        .post(format!(
            "{}/api/charts/scout-beta/2.0.0-100010/unyank",
            server.base_url
        ))
        .bearer_auth("yank-secret")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(unyank_dry.dry_run && unyank_dry.yanked && !unyank_dry.already_active);

    let unyank_live: UnyankResponse = client
        .post(format!(
            "{}/api/charts/scout-beta/2.0.0-100010/unyank",
            server.base_url
        ))
        .bearer_auth("yank-secret")
        .json(&json!({ "dryRun": false }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(!unyank_live.dry_run && !unyank_live.yanked && !unyank_live.already_active);

    let index_restored: HelmIndexDocument = serde_norway::from_str(
        &client
            .get(format!("{}/index.yaml", server.base_url))
            .send()
            .await?
            .text()
            .await?,
    )?;
    assert_eq!(index_restored.entries["scout-beta"].len(), 2);
    Ok(())
}

#[tokio::test]
async fn migrates_legacy_sqlite_schema_without_yank_columns() -> TestResult {
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let blobs_dir = data_dir.join("blobs");
    std::fs::create_dir_all(&blobs_dir)?;
    std::fs::create_dir_all(data_dir.join("staging"))?;

    let archive = build_chart_tgz("legacy", "1.0.0", "1.0.0", "legacy chart", None, "a: 1\n")?;
    let parsed = parse_chart_archive(&archive)?;
    std::fs::write(blobs_dir.join(&parsed.archive_filename), &archive)?;

    {
        let conn = Connection::open(data_dir.join("charts.sqlite3"))?;
        conn.execute_batch(
            "CREATE TABLE registry_meta (
               id INTEGER PRIMARY KEY CHECK (id = 1),
               catalog_revision INTEGER NOT NULL
             );
             INSERT INTO registry_meta (id, catalog_revision) VALUES (1, 1);
             CREATE TABLE chart_releases (
               name TEXT NOT NULL,
               version TEXT NOT NULL,
               app_version TEXT NOT NULL,
               description TEXT NOT NULL DEFAULT '',
               api_version TEXT NOT NULL DEFAULT 'v2',
               digest_hex TEXT NOT NULL,
               size_bytes INTEGER NOT NULL,
               content_fingerprint TEXT,
               created_at TEXT NOT NULL,
               archive_filename TEXT NOT NULL UNIQUE,
               PRIMARY KEY (name, version)
             );",
        )?;
        conn.execute(
            "INSERT INTO chart_releases (
               name, version, app_version, description, api_version,
               digest_hex, size_bytes, content_fingerprint, created_at, archive_filename
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![
                parsed.name,
                parsed.version,
                parsed.app_version,
                parsed.description,
                parsed.api_version,
                parsed.digest_hex,
                i64::try_from(parsed.size_bytes)?,
                parsed.content_fingerprint,
                "2026-01-01T00:00:00Z",
                parsed.archive_filename,
            ],
        )?;
    }

    let store = ChartStore::open(&data_dir, QuotaGate::enforcing(1024 * 1024))?;
    assert!(store.rendered_index_yaml()?.body.contains("legacy"));
    store
        .yank_release("legacy", "1.0.0", Some("superseded"))
        .await?;
    assert!(!store.rendered_index_yaml()?.body.contains("legacy"));
    assert!(blobs_dir.join(&parsed.archive_filename).is_file());
    Ok(())
}
