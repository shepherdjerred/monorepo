//! The axum middleware that turns a request into a span.

use std::time::{Instant, SystemTime};

use axum::extract::{MatchedPath, Request, State};
use axum::http::Method;
use axum::middleware::Next;
use axum::response::Response;

use crate::Enabled;
use crate::span::{RemoteParent, RequestSpan, random_trace_id};

/// Kubelet, blackbox and Prometheus requests. They outnumber real traffic and
/// say nothing metrics do not.
const UNTRACED_ROUTES: [&str; 3] = ["/healthz", "/readyz", "/metrics"];

/// The span ends when the response headers are ready. An upload's handler has
/// read the body by then; a streamed download has not finished sending, so one
/// that fails partway is still recorded as `200`.
pub(crate) async fn record_request(
    State(tracer): State<Enabled>,
    request: Request,
    next: Next,
) -> Response {
    let route = request.extensions().get::<MatchedPath>().cloned();
    if route
        .as_ref()
        .is_some_and(|route| UNTRACED_ROUTES.contains(&route.as_str()))
    {
        return next.run(request).await;
    }
    let method = method_name(request.method());
    let parent = request
        .headers()
        .get("traceparent")
        .and_then(|header| header.to_str().ok())
        .and_then(RemoteParent::parse);
    let start = SystemTime::now();
    let clock = Instant::now();

    let response = next.run(request).await;

    let status = response.status().as_u16();
    let trace_id = parent.map_or_else(random_trace_id, |parent| parent.trace_id);
    let recorded = parent.map_or_else(
        || status >= 500 || tracer.sampler.keeps(trace_id),
        |parent| parent.sampled,
    );
    if recorded {
        tracer.exporter.submit(RequestSpan {
            trace_id,
            parent_span_id: parent.map(|parent| parent.span_id),
            method,
            // A template such as `/charts/{filename}`. An unmatched path is
            // arbitrary caller input, so it is left out.
            route: route.map(|route| route.as_str().to_owned()),
            status,
            start,
            duration: clock.elapsed(),
        });
    }
    response
}

/// The method, with anything a caller made up reported as `_OTHER`.
fn method_name(method: &Method) -> &'static str {
    match method.as_str() {
        "GET" => "GET",
        "HEAD" => "HEAD",
        "POST" => "POST",
        "PUT" => "PUT",
        "DELETE" => "DELETE",
        "OPTIONS" => "OPTIONS",
        "PATCH" => "PATCH",
        "MKCOL" => "MKCOL",
        "PROPFIND" => "PROPFIND",
        _ => "_OTHER",
    }
}
