//! Turns a finished request into a priced trace and spend event.

mod estimate;

use super::capture::TeeCapture;
use super::operation::Operation;
use crate::catalog::ModelCatalog;
use crate::lifecycle::Lifecycle;
use crate::types::limits::{RateAdmission, settle_admission};
use crate::types::{
    BillingMode, CallerContext, CapturedTurn, CostBasis, GatewayStore, NormalizedUsage, Provider,
    TelemetrySink,
};
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{OwnedSemaphorePermit, oneshot};

pub(super) use estimate::{estimated_cost_usd, estimated_response, estimated_usage};

pub(super) struct FinalizeContext {
    pub(super) store: Arc<dyn GatewayStore>,
    pub(super) catalog: Arc<ModelCatalog>,
    pub(super) telemetry: Arc<dyn TelemetrySink>,
    pub(super) caller: CallerContext,
    pub(super) trace_id: String,
    pub(super) span_id: String,
    pub(super) provider: Provider,
    pub(super) model: String,
    pub(super) operation: Operation,
    pub(super) runs_model: bool,
    pub(super) endpoint: String,
    pub(super) fallback_count: u16,
    /// The status the client got.
    pub(super) client_status: u16,
    /// The provider's status, which decides what it charged for. `None` if it never answered.
    pub(super) status_code: Option<u16>,
    pub(super) started_at: DateTime<Utc>,
    pub(super) timer: Instant,
    pub(super) request_headers: HashMap<String, String>,
    pub(super) response_headers: HashMap<String, String>,
    /// With its share of the memory for parsed requests.
    pub(super) request: (Value, Option<OwnedSemaphorePermit>),
    pub(super) submitted_usage: NormalizedUsage,
    pub(super) admission: Option<RateAdmission>,
    pub(super) content_type: Option<String>,
    pub(super) content_encoding: Option<String>,
}

/// Record the turn once the provider's answer has ended, even if the client is gone by then.
///
/// Send the status the client got if it is not the provider's. Dropping the sender keeps that one.
pub(super) fn record_when_done(
    lifecycle: &Lifecycle,
    mut ctx: FinalizeContext,
    capture: oneshot::Receiver<TeeCapture>,
) -> oneshot::Sender<u16> {
    let (sender, client_status) = oneshot::channel();
    lifecycle.spawn(async move {
        if let Ok(capture) = capture.await {
            if let Ok(status) = client_status.await {
                ctx.client_status = status;
            }
            finalize_http_turn(ctx, capture).await;
        }
    });
    sender
}

pub(super) async fn finalize_http_turn(ctx: FinalizeContext, capture: TeeCapture) {
    let ended_at = Utc::now();
    let duration_ms = u64::try_from(ctx.timer.elapsed().as_millis()).unwrap_or(u64::MAX);

    let response_body =
        capture.archived_body(ctx.content_type.as_deref(), ctx.content_encoding.as_deref());
    // A stored response comes back with the usage its creation was already charged for.
    let mut usage = if ctx.runs_model {
        capture.facts.usage
    } else {
        NormalizedUsage::default()
    };
    // A provider does not charge for what it refused.
    if ctx.status_code.is_some_and(|status| status < 400) {
        let submitted = ctx.submitted_usage;
        usage.audio_duration_seconds = usage
            .audio_duration_seconds
            .or(submitted.audio_duration_seconds);
        usage.input_chars = submitted.input_chars;
    }
    let refused = ctx.status_code.is_some_and(|status| status >= 400);
    // Usage a provider never reported keeps its estimate.
    if let Some(admission) = &ctx.admission
        && (usage.total_tokens > 0 || refused || !ctx.runs_model)
    {
        settle_admission(ctx.store.as_ref(), admission, usage.total_tokens).await;
    }
    let response_model = capture.facts.model;

    let model_for_cost = response_model.as_deref().unwrap_or(&ctx.model);
    let billed = if ctx.operation == Operation::Decisions {
        usage.without_output()
    } else {
        usage.clone()
    };
    let price = ctx
        .catalog
        .price_usage(model_for_cost, &billed, ended_at)
        .or_else(|| ctx.catalog.price_usage(&ctx.model, &billed, ended_at))
        .filter(|_| ctx.runs_model);
    let has_usage = usage.has_priceable_usage();
    let failed = refused && !has_usage;
    let unpriced_basis = if failed || !ctx.runs_model {
        CostBasis::NotApplicable
    } else {
        CostBasis::Unknown
    };
    let (request_body, request_memory) = ctx.request;
    let estimate = if price.is_none() && unpriced_basis == CostBasis::Unknown && !has_usage {
        let models = [model_for_cost, ctx.model.as_str()];
        let window = models
            .into_iter()
            .find_map(|model| ctx.catalog.pricing_entry(model)?.context_window);
        let seen = capture.facts.streamed_tokens;
        estimated_usage(ctx.operation, &request_body, seen, window)
            .and_then(|usage| estimated_cost_usd(&ctx.catalog, models, &usage, ended_at))
    } else {
        None
    };
    let mut turn = CapturedTurn {
        trace_id: ctx.trace_id,
        span_id: ctx.span_id,
        parent_span_id: ctx.caller.parent_span_id.clone(),
        billing_mode: BillingMode::Api,
        provider: ctx.provider,
        model: ctx.model,
        response_model,
        operation: ctx.operation.as_str().to_owned(),
        endpoint: ctx.endpoint,
        caller: ctx.caller,
        status_code: ctx.client_status,
        duration_ms,
        usage,
        ttft_ms: capture.facts.ttft_ms,
        catalog_cost_usd: None,
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: Some(unpriced_basis),
        cost_basis_model: None,
        fallback_count: ctx.fallback_count,
        tier_rate_missing: false,
        request_headers: ctx.request_headers,
        response_headers: ctx.response_headers,
        request_body,
        response_body,
        started_at: ctx.started_at,
        ended_at,
    };
    if let Some(price) = price {
        turn.apply_price(price);
    }
    record_api_turn(ctx.store.as_ref(), ctx.telemetry.as_ref(), turn, estimate).await;
    drop(request_memory);
}

/// Record a turn. `estimate` is what it may have cost, in USD, for one without a price.
pub(super) async fn record_api_turn(
    store: &dyn GatewayStore,
    telemetry: &dyn TelemetrySink,
    turn: CapturedTurn,
    estimate: Option<f64>,
) {
    let model = turn.response_model.as_deref().unwrap_or(&turn.model);
    let mut event = turn.spend_event(model);
    event.details.estimated_cost_usd = estimate;
    if let Err(err) = store.record_spend(event).await {
        tracing::error!(error = %err, operation = %turn.operation, "failed to record spend event");
    }
    telemetry.record_turn(turn).await;
}
