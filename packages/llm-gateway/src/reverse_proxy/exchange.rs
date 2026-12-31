//! One admitted request, from sending it to a provider until its spend is on record.
//!
//! It runs in a task of its own. A provider charges for what it was asked, whether or not the
//! caller waited for the answer.

use super::capture::{ArchiveLimit, TeeCapture, TeeStream};
use super::claude_chat::translate_body;
use super::inbound::InboundBody;
use super::observer::ResponseObserver;
use super::operation::Operation;
use super::recording::{FinalizeContext, finalize_http_turn, record_when_done};
use super::rejections::add_budget_warning;
use super::routing::{Asked, Dispatch, Served};
use super::upstream::is_hop_by_hop_header;
use super::{
    Entry, FALLBACK_HEADER, ReverseProxyState, error_response, header_value_str,
    sanitize_headers_for_capture,
};
use crate::body_scan::value_memory::value_bytes;
use crate::policy::PolicyDecision;
use crate::types::limits::release_admission;
use crate::types::{CallerContext, GatewayError, NormalizedUsage, Provider, VirtualKeyRecord};
use abandoned::{ABANDONED_TEE_BYTES, Caller};
use axum::body::Body;
use axum::http::header::{CONTENT_LENGTH, CONTENT_TYPE, HeaderValue};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use serde_json::Value;
use std::collections::HashMap;
use std::pin::pin;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::oneshot;

pub(super) mod abandoned;

/// What the ledger says that a caller got who left before there was an answer.
const CLIENT_CLOSED_REQUEST: u16 = 499;

pub(super) struct Exchange {
    pub(super) state: Arc<ReverseProxyState>,
    pub(super) key: VirtualKeyRecord,
    pub(super) decision: PolicyDecision,
    pub(super) inbound: InboundBody,
    pub(super) entry: Entry,
    pub(super) rest: String,
    pub(super) method: Method,
    pub(super) headers: HeaderMap,
    pub(super) query: Option<String>,
    pub(super) turn: TurnMeta,
}

/// What is known of a turn before a provider is asked.
pub(super) struct TurnMeta {
    pub(super) caller: CallerContext,
    pub(super) trace_id: String,
    pub(super) span_id: String,
    pub(super) requested_model: Option<String>,
    pub(super) operation: Operation,
    pub(super) runs_model: bool,
    pub(super) submitted_usage: NormalizedUsage,
    pub(super) started_at: DateTime<Utc>,
    pub(super) timer: Instant,
}

/// The response for the caller, and whether to read it to its end if the caller is gone.
struct Answer {
    response: Response,
    is_stream: bool,
}

impl Exchange {
    fn is_private_support_moderation(&self) -> bool {
        self.key.workload == "support-moderation"
            && self
                .turn
                .operation
                .is_zero_cost_moderation(&self.method, &self.rest)
    }
    /// The response for the caller. If the caller leaves, the request goes on without them.
    pub(super) async fn run(self) -> Response {
        let (_present, caller) = Caller::arrive();
        let (hand_over, response) = oneshot::channel();
        let lifecycle = self.state.lifecycle.clone();
        lifecycle.spawn(self.serve(caller, hand_over));
        response.await.unwrap_or_else(|_| {
            error_response(&GatewayError::Internal(
                "the request ended without a response".to_owned(),
            ))
        })
    }

    async fn serve(mut self, caller: Caller, hand_over: oneshot::Sender<Response>) {
        let abandoned = self.state.abandoned.clone();
        let abandoned = abandoned.out_of_time(caller.clone(), self.memory_bytes());
        let archived = ArchiveLimit::default();
        let left = async {
            caller.left().await;
            archived.lower_to(ABANDONED_TEE_BYTES);
            std::future::pending::<()>().await;
        };
        let expired = self.state.lifecycle.clone().expired();
        let mut out_of_time = pin!(async {
            tokio::select! {
                () = left => {}
                () = abandoned => {}
                () = expired => {}
            }
        });

        let dispatch = Dispatch {
            state: &self.state,
            key: &self.key,
            method: self.method.clone(),
            headers: &self.headers,
            query: self.query.as_deref(),
            route: self.entry.format(),
            rest: &self.rest,
            caller: &caller,
            asked: Mutex::default(),
        };
        let sent = tokio::select! {
            biased;
            sent = dispatch.send(&self.decision, &mut self.inbound) => sent,
            () = &mut out_of_time => Err(GatewayError::Upstream(
                "the request did not end in time".to_owned(),
            )),
        };
        let unanswered = dispatch.unanswered();
        let served = match sent {
            Ok(served) => served,
            Err(error) => {
                let response = error_response(&error);
                let status = response.status().as_u16();
                let status = hand_over
                    .send(response)
                    .map_or(CLIENT_CLOSED_REQUEST, |()| status);
                return self.record_unanswered(unanswered, status).await;
            }
        };

        if caller.has_left() {
            archived.lower_to(ABANDONED_TEE_BYTES);
        }
        let answer = tokio::select! {
            biased;
            answer = self.answer(served, &archived) => answer,
            () = &mut out_of_time => return,
        };
        if let Err(response) = hand_over.send(answer.response)
            && !answer.is_stream
        {
            // The usage is at the end of the answer. Closing a stream stops the provider instead.
            let mut chunks = response.into_body().into_data_stream();
            let read = async { while let Some(Ok(_)) = chunks.next().await {} };
            tokio::select! {
                biased;
                () = read => {}
                () = out_of_time => {}
            }
        }
    }

    /// About what the request takes until it is answered.
    fn memory_bytes(&self) -> usize {
        let parsed = self.inbound.json().map_or(0, value_bytes);
        let bytes = self.inbound.bytes().len() + parsed.max(self.inbound.held_bytes());
        let mut targets = self.decision.fallbacks.iter().map(|target| target.provider);
        let to_claude = self.decision.provider == Provider::Anthropic
            || targets.any(|provider| provider == Provider::Anthropic);
        // A request translated for Claude exists twice if a fallback may need the first one.
        if to_claude
            && !self.decision.fallbacks.is_empty()
            && self.entry.format() != Provider::Anthropic
        {
            bytes * 2
        } else {
            bytes
        }
    }

    /// Record a request that got no answer. One that no provider can have run costs nothing.
    async fn record_unanswered(self, asked: Option<Asked>, client_status: u16) {
        let Some(asked) = asked else {
            let admission = self.decision.admission.as_ref();
            return release_admission(self.state.store.as_ref(), admission).await;
        };
        let model = asked.model.or_else(|| self.turn.requested_model.clone());
        let mut recorded = self.into_record(asked.provider, model, client_status);
        recorded.fallback_count = asked.passed_over;
        finalize_http_turn(recorded, TeeCapture::default()).await;
    }

    fn into_record(
        self,
        provider: Provider,
        model: Option<String>,
        client_status: u16,
    ) -> FinalizeContext {
        let private = self.is_private_support_moderation();
        FinalizeContext {
            store: self.state.store.clone(),
            catalog: self.state.catalog.clone(),
            telemetry: self.state.telemetry.clone(),
            caller: self.turn.caller,
            trace_id: self.turn.trace_id,
            span_id: self.turn.span_id,
            provider,
            model: model.unwrap_or_else(|| "unknown".to_owned()),
            operation: self.turn.operation,
            runs_model: self.turn.runs_model,
            endpoint: self.entry.endpoint(&self.rest),
            fallback_count: 0,
            client_status,
            status_code: None,
            started_at: self.turn.started_at,
            timer: self.turn.timer,
            request_headers: if private {
                HashMap::new()
            } else {
                sanitize_headers_for_capture(&self.headers)
            },
            response_headers: HashMap::new(),
            request: if private {
                (Value::Null, None)
            } else {
                self.inbound.into_archive()
            },
            submitted_usage: self.turn.submitted_usage,
            admission: self.decision.admission,
            content_type: None,
            content_encoding: None,
        }
    }

    /// Start to record the provider's answer, and turn it into the response for the caller.
    async fn answer(self, mut served: Served, archived: &ArchiveLimit) -> Answer {
        let private = self.is_private_support_moderation();
        if private {
            archived.lower_to(0);
        }
        let upstream = served.response;
        let model = served.model.or_else(|| self.turn.requested_model.clone());
        let status =
            StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let headers = upstream.headers().clone();
        let content_type = header_value_str(&headers, "content-type");
        let content_encoding = header_value_str(&headers, "content-encoding");
        let is_stream = content_type
            .as_deref()
            .is_some_and(|kind| kind.to_ascii_lowercase().contains("event-stream"));

        let mut client_headers = HeaderMap::new();
        for (name, value) in &headers {
            if !is_hop_by_hop_header(name.as_str()) {
                client_headers.append(name.clone(), value.clone());
            }
        }
        add_budget_warning(&mut client_headers, &served.soft_limits);
        if served.fallback_count > 0
            && let Some(model) = &model
            && let Ok(target) =
                HeaderValue::from_str(&format!("{}/{model}", served.provider.as_str()))
        {
            client_headers.insert(FALLBACK_HEADER, target);
        }

        let observer = ResponseObserver::new(
            content_type.as_deref(),
            content_encoding.as_deref(),
            self.turn.operation,
            self.turn.timer,
        );
        let lifecycle = self.state.lifecycle.clone();
        let answers = self.state.answers.clone();
        let mut recorded = self.into_record(served.provider, model, status.as_u16());
        recorded.status_code = Some(status.as_u16());
        recorded.fallback_count = served.fallback_count;
        if !private {
            recorded.response_headers = sanitize_headers_for_capture(&headers);
        }
        recorded.content_type.clone_from(&content_type);
        recorded.content_encoding = content_encoding;
        if let Some(request) = &mut served.translated
            && !private
            && !request.body.is_null()
        {
            recorded.request.0 = std::mem::take(&mut request.body);
        }
        let (tx, rx) = oneshot::channel::<TeeCapture>();
        let client_status = record_when_done(&lifecycle, recorded, rx);

        let stream = TeeStream::new(
            upstream.bytes_stream(),
            observer,
            tx,
            archived.clone(),
            lifecycle.expired(),
        );
        let body = if let Some(request) = &served.translated {
            let translated =
                match translate_body(request, status, content_type.as_deref(), stream, &answers)
                    .await
                {
                    Ok(translated) => translated,
                    Err(err) => {
                        let mut response = error_response(&err);
                        // OpenAI's clients repeat a `502` unless told not to. Claude did answer,
                        // so that would be charged again.
                        let no = HeaderValue::from_static("false");
                        response.headers_mut().insert("x-should-retry", no);
                        let _ = client_status.send(response.status().as_u16());
                        return Answer {
                            response,
                            is_stream: false,
                        };
                    }
                };
            client_headers.remove(CONTENT_LENGTH);
            client_headers.insert(
                CONTENT_TYPE,
                HeaderValue::from_static(translated.content_type),
            );
            translated.body
        } else {
            Body::from_stream(stream)
        };
        let mut response = Response::new(body);
        *response.status_mut() = status;
        *response.headers_mut() = client_headers;
        Answer {
            response,
            is_stream,
        }
    }
}

#[cfg(test)]
mod cut_off_tests;
#[cfg(test)]
mod memory_tests;
