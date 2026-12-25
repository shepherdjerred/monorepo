//! Serves OpenAI chat completions with Claude, by translating to and from the Messages API.
//!
//! Anthropic's own compatible endpoint cannot cache prompts, so the gateway translates instead.
//! <https://platform.claude.com/docs/en/api/openai-sdk>

use crate::types::GatewayError;
use axum::body::{Body, Bytes};
use axum::http::StatusCode;
use chrono::Utc;
use futures_util::{Stream, StreamExt, TryStreamExt};
use response::{translate_error, translate_response};
use std::io;
use stream::ChunkTranslator;

mod answer_memory;
mod fields;
mod messages;
mod request;
mod response;
mod stream;

pub(super) use answer_memory::AnswerMemory;
pub(super) use request::{ClaudeRequest, translate_request};

/// Later versions refuse `temperature` and `top_p` on every model, including those that take them.
/// <https://platform.claude.com/docs/en/api/versioning>
pub(super) const ANTHROPIC_VERSION: &str = "2023-06-01";

pub(super) struct TranslatedBody {
    pub(super) content_type: &'static str,
    pub(super) body: Body,
}

/// Translate Claude's answer to `request`. A stream is translated as it arrives.
pub(super) async fn translate_body<S>(
    request: &ClaudeRequest,
    status: StatusCode,
    content_type: Option<&str>,
    answer: S,
    memory: &AnswerMemory,
) -> Result<TranslatedBody, GatewayError>
where
    S: Stream<Item = io::Result<Bytes>> + Send + 'static,
{
    let created = Utc::now().timestamp();
    if status.is_success() && content_type.is_some_and(|kind| kind.contains("event-stream")) {
        let mut translator = ChunkTranslator::new(request.include_usage, created);
        let chunks = answer
            .map_ok(Some)
            .chain(futures_util::stream::once(std::future::ready(Ok(None))))
            .map_ok(move |bytes| {
                Bytes::from(match bytes {
                    Some(bytes) => translator.push(&bytes),
                    None => translator.end(),
                })
            })
            .try_filter(|chunk| std::future::ready(!chunk.is_empty()));
        return Ok(TranslatedBody {
            content_type: "text/event-stream",
            body: Body::from_stream(chunks.boxed()),
        });
    }
    let translate = |answer| {
        if status.is_success() {
            translate_response(answer, created)
        } else {
            Ok(translate_error(&answer, status.as_u16()))
        }
    };
    Ok(TranslatedBody {
        content_type: "application/json",
        body: memory.translate(answer, translate).await?,
    })
}

#[cfg(test)]
mod gateway_tests;
#[cfg(test)]
mod tests;
