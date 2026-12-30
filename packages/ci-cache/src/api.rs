use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::auth::{bearer_unauthorized_response, verify_bearer};
use crate::config::{RELEASE_MARKER, Release};
use crate::purge::{DEFAULT_PURGE_BATCH_SIZE, MAX_PURGE_BATCH_SIZE, PurgeOutcome};

const MAX_PURGE_BODY_BYTES: usize = 16 * 1024;

pub async fn healthz() -> impl IntoResponse {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        "ok\n",
    )
}

pub async fn readyz(State(state): State<Arc<AppState>>) -> Response {
    match state.store.check_ready().await {
        Ok(()) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "ready" })),
        )
            .into_response(),
        Err(err) => {
            tracing::error!(error = %err, "readiness probe failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "status": "not_ready",
                    "reason": "storage_unavailable"
                })),
            )
                .into_response()
        }
    }
}

pub async fn metrics(State(state): State<Arc<AppState>>) -> Response {
    let gauges = match state.store.namespace_gauges().await {
        Ok(list) => list,
        Err(err) => {
            tracing::error!(error = %err, "failed to read namespace gauges");
            return (StatusCode::INTERNAL_SERVER_ERROR, "metrics error\n").into_response();
        }
    };
    let text = state.metrics.render(&gauges, state.tracer.dropped_spans());
    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        text,
    )
        .into_response()
}

pub async fn summary(State(state): State<Arc<AppState>>) -> Response {
    match state.store.summary(&state.config).await {
        Ok(payload) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(payload),
        )
            .into_response(),
        Err(err) => {
            tracing::error!(error = %err, "failed to compute cache summary");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "summary unavailable" })),
            )
                .into_response()
        }
    }
}

fn default_dry_run() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PurgeRequest {
    #[serde(default)]
    namespace: Option<String>,
    #[serde(default = "default_dry_run")]
    dry_run: bool,
    #[serde(default)]
    confirm_namespace: Option<String>,
    #[serde(default)]
    batch_size: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PurgeResponse {
    namespace: String,
    dry_run: bool,
    batch_size: usize,
    matched_entries: u64,
    matched_bytes: u64,
    deleted_entries: u64,
    deleted_bytes: u64,
    remaining_entries: u64,
    has_more: bool,
    sample_keys: Vec<String>,
}

struct ValidatedPurge {
    namespace: String,
    dry_run: bool,
    batch_size: usize,
}

fn is_valid_purge_namespace(namespace: &str) -> bool {
    !namespace.is_empty()
        && namespace.len() <= 128
        && !namespace.eq_ignore_ascii_case("all")
        && !namespace.contains("..")
        && namespace
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'-' | b'_' | b'.'))
}

fn bad_request_json(message: &'static str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": message })),
    )
        .into_response()
}

fn validate_purge_request(req: PurgeRequest) -> Result<ValidatedPurge, &'static str> {
    let Some(namespace) = req.namespace else {
        return Err("namespace is required and must be a single non-wildcard namespace");
    };
    if !is_valid_purge_namespace(&namespace) {
        return Err("namespace is required and must be a single non-wildcard namespace");
    }
    let batch_size = match req.batch_size {
        Some(0) => return Err("batchSize must be at least 1"),
        Some(requested) => requested.min(MAX_PURGE_BATCH_SIZE),
        None => DEFAULT_PURGE_BATCH_SIZE,
    };
    if !req.dry_run && req.confirm_namespace.as_deref() != Some(namespace.as_str()) {
        return Err("confirmNamespace must match namespace when dryRun is false");
    }
    Ok(ValidatedPurge {
        namespace,
        dry_run: req.dry_run,
        batch_size,
    })
}

fn purge_response(validated: &ValidatedPurge, outcome: PurgeOutcome) -> Response {
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(PurgeResponse {
            namespace: validated.namespace.clone(),
            dry_run: validated.dry_run,
            batch_size: validated.batch_size,
            matched_entries: outcome.matched_entries,
            matched_bytes: outcome.matched_bytes,
            deleted_entries: outcome.deleted_entries,
            deleted_bytes: outcome.deleted_bytes,
            remaining_entries: outcome.remaining_entries,
            has_more: outcome.has_more,
            sample_keys: outcome.sample_keys,
        }),
    )
        .into_response()
}

pub async fn purge_namespace(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    if !verify_bearer(&headers, state.config.turbo_token.as_deref()) {
        return bearer_unauthorized_response();
    }
    let bytes = match axum::body::to_bytes(body, MAX_PURGE_BODY_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({ "error": "purge request payload too large" })),
            )
                .into_response();
        }
    };
    let req: PurgeRequest = match serde_json::from_slice(&bytes) {
        Ok(parsed) => parsed,
        Err(_) => return bad_request_json("invalid purge request json"),
    };
    let validated = match validate_purge_request(req) {
        Ok(v) => v,
        Err(msg) => return bad_request_json(msg),
    };

    let result = if validated.dry_run {
        state
            .store
            .dry_run_purge_namespace(&validated.namespace, validated.batch_size)
            .await
    } else {
        state
            .store
            .purge_namespace_batch(&validated.namespace, validated.batch_size)
            .await
    };

    match result {
        Ok(outcome) => {
            let metric_outcome = if validated.dry_run {
                "dry_run"
            } else {
                state.metrics.record_evictions(
                    &validated.namespace,
                    "purge",
                    outcome.deleted_entries,
                );
                tracing::info!(
                    namespace = %validated.namespace,
                    batch_size = validated.batch_size,
                    deleted_entries = outcome.deleted_entries,
                    deleted_bytes = outcome.deleted_bytes,
                    remaining_entries = outcome.remaining_entries,
                    has_more = outcome.has_more,
                    "purged cache namespace batch"
                );
                "purged"
            };
            state
                .metrics
                .record_request("admin", &validated.namespace, "purge", metric_outcome);
            purge_response(&validated, outcome)
        }
        Err(err) => {
            tracing::error!(error = %err, namespace = %validated.namespace, "admin purge failed");
            state
                .metrics
                .record_request("admin", &validated.namespace, "purge", "error");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "purge failed" })),
            )
                .into_response()
        }
    }
}

fn content_type_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn safe_relative_static_path(base: &Path, req_path: &str) -> Option<PathBuf> {
    let rel = req_path.trim_start_matches('/');
    if rel.is_empty() {
        return None;
    }
    let mut joined = base.to_path_buf();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(seg) => joined.push(seg),
            _ => return None,
        }
    }
    Some(joined)
}

fn render_index(html: &str, release: &Release) -> Option<String> {
    let (before, after) = html.split_once(RELEASE_MARKER)?;
    if !before.ends_with(r#"<meta name="ci-cache-release" content=""#)
        || !after.starts_with(r#"" />"#)
        || after.contains(RELEASE_MARKER)
        || html.matches(r#"name="ci-cache-release""#).count() != 1
    {
        return None;
    }
    Some(format!("{before}{}{after}", release.as_str()))
}

pub async fn serve_spa(State(state): State<Arc<AppState>>, uri: Uri) -> Response {
    let req_path = uri.path();
    let static_dir = &state.config.static_dir;
    let index_path = static_dir.join("index.html");

    if let Some(candidate) = safe_relative_static_path(static_dir, req_path)
        && !candidate
            .as_os_str()
            .eq_ignore_ascii_case(index_path.as_os_str())
        && let Ok(meta) = tokio::fs::metadata(&candidate).await
        && meta.is_file()
    {
        return match tokio::fs::read(&candidate).await {
            Ok(bytes) => {
                let cache_control = if req_path.starts_with("/assets/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                };
                (
                    StatusCode::OK,
                    [
                        (header::CONTENT_TYPE, content_type_for_path(&candidate)),
                        (header::CACHE_CONTROL, cache_control),
                    ],
                    Body::from(bytes),
                )
                    .into_response()
            }
            Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "asset read error\n").into_response(),
        };
    }

    // Do not serve SPA HTML fallback for missing hashed assets or API paths.
    if req_path.starts_with("/assets/") || req_path.starts_with("/api/") {
        return (StatusCode::NOT_FOUND, "not found\n").into_response();
    }

    let html = match tokio::fs::read_to_string(index_path).await {
        Ok(html) => html,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return (
                StatusCode::NOT_FOUND,
                "UI assets not found (run vite build)\n",
            )
                .into_response();
        }
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "asset read error\n").into_response(),
    };
    let Some(index) = render_index(&html, &state.config.release) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "invalid SPA release marker\n",
        )
            .into_response();
    };
    (
        [(header::CACHE_CONTROL, "no-cache")],
        axum::response::Html(index),
    )
        .into_response()
}
