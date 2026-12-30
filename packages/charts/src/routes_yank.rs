use axum::Json;
use axum::body::{Body, to_bytes};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use serde::de::DeserializeOwned;

use crate::auth::verify_yank_auth;
use crate::error::AppError;
use crate::routes::AppState;
use crate::storage_yank::{UnyankMutationOutcome, YankMutationOutcome};
use crate::yank::{UnyankRequest, UnyankResponse, YankRequest, YankResponse};

const YANK_BODY_LIMIT_BYTES: usize = 64 * 1024;

async fn parse_optional_json_body<T: DeserializeOwned + Default>(
    body: Body,
) -> Result<T, AppError> {
    let raw = to_bytes(body, YANK_BODY_LIMIT_BYTES)
        .await
        .map_err(|err| AppError::BadRequest(format!("invalid request body: {err}")))?;
    if raw.iter().all(u8::is_ascii_whitespace) {
        return Ok(T::default());
    }
    serde_json::from_slice(&raw)
        .map_err(|err| AppError::BadRequest(format!("invalid JSON body: {err}")))
}

pub(crate) async fn handle_yank_chart(
    State(state): State<AppState>,
    Path((name, version)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Result<impl IntoResponse, AppError> {
    verify_yank_auth(&headers, state.yank_token.as_ref())?;
    let req: YankRequest = parse_optional_json_body(body).await?;

    let Some(release) = state.store.get_stored_release(&name, &version)? else {
        return Err(AppError::NotFound(format!(
            "chart release '{name}@{version}' not found"
        )));
    };

    let active_references = state
        .reference_checker
        .check_references(&name, &version)
        .await?;
    let blocked = !active_references.is_empty() && !req.force;

    if req.dry_run {
        let already_yanked = release.yanked_at.is_some();
        return Ok((
            StatusCode::OK,
            Json(YankResponse {
                chart: release.name,
                version: release.version,
                dry_run: true,
                yanked: already_yanked,
                already_yanked,
                would_yank: !already_yanked && !blocked,
                blocked,
                yanked_at: release.yanked_at,
                reason: release.yank_reason.or(req.reason),
                archive_preserved: true,
                archive_filename: release.archive_filename,
                active_references,
            }),
        ));
    }

    if blocked {
        return Err(AppError::ChartReferenced {
            chart: name,
            version,
            active_references,
        });
    }

    let outcome = state
        .store
        .yank_release(&name, &version, req.reason.as_deref())
        .await?;
    let (updated, already_yanked) = match outcome {
        YankMutationOutcome::Yanked(r) => (r, false),
        YankMutationOutcome::AlreadyYanked(r) => (r, true),
    };

    tracing::info!(
        chart = %updated.name,
        version = %updated.version,
        already_yanked,
        forced = req.force,
        active_reference_count = active_references.len(),
        "chart release yanked (archive preserved on disk)"
    );

    Ok((
        StatusCode::OK,
        Json(YankResponse {
            chart: updated.name,
            version: updated.version,
            dry_run: false,
            yanked: true,
            already_yanked,
            would_yank: false,
            blocked: false,
            yanked_at: updated.yanked_at,
            reason: updated.yank_reason,
            archive_preserved: true,
            archive_filename: updated.archive_filename,
            active_references,
        }),
    ))
}

pub(crate) async fn handle_unyank_chart(
    State(state): State<AppState>,
    Path((name, version)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Result<impl IntoResponse, AppError> {
    verify_yank_auth(&headers, state.yank_token.as_ref())?;
    let req: UnyankRequest = parse_optional_json_body(body).await?;

    let Some(release) = state.store.get_stored_release(&name, &version)? else {
        return Err(AppError::NotFound(format!(
            "chart release '{name}@{version}' not found"
        )));
    };

    if req.dry_run {
        let already_active = release.yanked_at.is_none();
        return Ok((
            StatusCode::OK,
            Json(UnyankResponse {
                chart: release.name,
                version: release.version,
                dry_run: true,
                yanked: !already_active,
                already_active,
                archive_filename: release.archive_filename,
            }),
        ));
    }

    let outcome = state.store.unyank_release(&name, &version).await?;
    let (updated, already_active) = match outcome {
        UnyankMutationOutcome::Unyanked(r) => (r, false),
        UnyankMutationOutcome::AlreadyActive(r) => (r, true),
    };

    tracing::info!(
        chart = %updated.name,
        version = %updated.version,
        already_active,
        "chart release unyanked"
    );

    Ok((
        StatusCode::OK,
        Json(UnyankResponse {
            chart: updated.name,
            version: updated.version,
            dry_run: false,
            yanked: false,
            already_active,
            archive_filename: updated.archive_filename,
        }),
    ))
}
