//! A client's request body: the model it names, how to rename it, and what it says about usage.

use super::multipart::{FormIndex, is_multipart};
use super::operation::Operation;
use super::{MAX_REQUEST_BODY_BYTES, audio_length};
use crate::body_scan::json_memory::{MAX_STRUCTURE_BYTES, structure_bytes};
use crate::types::{GatewayError, NormalizedUsage};
use axum::body::{Body, Bytes};
use axum::http::HeaderMap;
use http_body_util::LengthLimitError;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// Memory for the parsed requests of all clients, besides their text.
pub(super) const REQUEST_MEMORY_KIB: usize = 64 * 1024;
/// Requests that need at most this have room of their own, so a few large ones cannot hold them up.
pub(super) const SMALL_STRUCTURE_BYTES: usize = 64 * 1024;
/// Enough for 512 of the largest small requests at once.
pub(super) const SMALL_REQUEST_MEMORY_KIB: usize = 32 * 1024;
const REQUEST_MEMORY_TIMEOUT: Duration = Duration::from_secs(10);

/// Requests stay parsed until they are archived, so what they take together has a limit.
#[derive(Clone)]
pub(crate) struct RequestMemory {
    large: Arc<Semaphore>,
    small: Arc<Semaphore>,
}

impl Default for RequestMemory {
    fn default() -> Self {
        Self {
            large: Arc::new(Semaphore::new(REQUEST_MEMORY_KIB)),
            small: Arc::new(Semaphore::new(SMALL_REQUEST_MEMORY_KIB)),
        }
    }
}

impl RequestMemory {
    /// The body of a batch request, with the room to parse it.
    pub(super) async fn read_batch(
        &self,
        body: Body,
    ) -> Result<(Bytes, Option<OwnedSemaphorePermit>), GatewayError> {
        let bytes = read_body(body).await?;
        let held = self.hold(&bytes).await?;
        Ok((bytes, held))
    }

    /// Room to parse `bytes`, waiting for other requests to finish if there is none.
    async fn hold(&self, bytes: &[u8]) -> Result<Option<OwnedSemaphorePermit>, GatewayError> {
        let structure = structure_bytes(bytes);
        if structure > MAX_STRUCTURE_BYTES {
            return Err(GatewayError::TooLarge(format!(
                "the JSON in its body of {} bytes has too many values",
                bytes.len()
            )));
        }
        let memory = if structure <= SMALL_STRUCTURE_BYTES {
            &self.small
        } else {
            &self.large
        };
        let kib = u32::try_from(structure.div_ceil(1024)).unwrap_or(u32::MAX);
        let room = Arc::clone(memory).acquire_many_owned(kib);
        match tokio::time::timeout(REQUEST_MEMORY_TIMEOUT, room).await {
            Ok(held) => Ok(held.ok()),
            Err(_) => Err(GatewayError::RateLimited(
                "the gateway is busy with other requests; try again".to_owned(),
            )),
        }
    }
}

/// The whole body, unless it is longer than allowed or breaks off.
pub(super) async fn read_body(body: Body) -> Result<Bytes, GatewayError> {
    axum::body::to_bytes(body, MAX_REQUEST_BODY_BYTES)
        .await
        .map_err(|error| {
            let source = std::error::Error::source(&error);
            if source.is_some_and(|source| source.is::<LengthLimitError>()) {
                GatewayError::TooLarge(format!(
                    "its body has more than {MAX_REQUEST_BODY_BYTES} bytes"
                ))
            } else {
                GatewayError::BadRequest(format!("failed to read request body: {error}"))
            }
        })
}

pub(super) struct InboundBody {
    /// Has to outlive the parsed request.
    memory: Option<OwnedSemaphorePermit>,
    bytes: Bytes,
    json: Option<Value>,
    form: Option<FormIndex>,
}

impl InboundBody {
    pub(super) async fn parse(
        headers: &HeaderMap,
        bytes: Bytes,
        memory: &RequestMemory,
    ) -> Result<Self, GatewayError> {
        let content_type = headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        let is_multipart = is_multipart(content_type);
        let form = if is_multipart {
            FormIndex::parse(content_type, &bytes)?
        } else {
            None
        };
        let (memory, json) = if !is_multipart && is_json(content_type, &bytes) {
            let held = memory.hold(&bytes).await?;
            (held, serde_json::from_slice(&bytes).ok())
        } else {
            (None, None)
        };
        Ok(Self {
            memory,
            bytes,
            json,
            form,
        })
    }

    pub(super) fn model(&self) -> Option<&str> {
        match &self.form {
            Some(form) => form.model.as_ref().map(|(model, _)| model.as_str()),
            None => self.json.as_ref()?.get("model")?.as_str(),
        }
    }

    pub(super) fn estimated_tokens(&self) -> u64 {
        if self.bytes.is_empty() {
            0
        } else {
            u64::try_from((self.bytes.len() / 4).max(1)).unwrap_or(1)
        }
    }

    /// Usage a provider bills for but may not report back.
    pub(super) fn submitted_usage(&self, operation: Operation) -> NormalizedUsage {
        let mut usage = NormalizedUsage::default();
        if operation.is_transcription() {
            usage.audio_duration_seconds = self
                .form
                .as_ref()
                .and_then(|form| self.bytes.get(form.file.clone()?))
                .and_then(audio_length::seconds);
        } else if operation == Operation::Speech {
            let input = self.json.as_ref().and_then(|json| json.get("input"));
            usage.input_chars = input
                .and_then(Value::as_str)
                .and_then(|text| u64::try_from(text.chars().count()).ok())
                .unwrap_or(0);
        }
        usage
    }

    /// Name `model` in place of the model the client asked for.
    pub(super) fn rename_model(&mut self, model: &str) {
        if let Some((name, range)) = self.form.as_mut().and_then(|form| form.model.as_mut()) {
            let (Some(before), Some(after)) =
                (self.bytes.get(..range.start), self.bytes.get(range.end..))
            else {
                return;
            };
            let renamed = [before, model.as_bytes(), after].concat();
            *range = range.start..range.start + model.len();
            model.clone_into(name);
            self.bytes = renamed.into();
        } else if let Some(Value::Object(fields)) = &mut self.json
            && let Some(name) = fields.get_mut("model")
        {
            *name = Value::String(model.to_owned());
            if let Ok(encoded) = serde_json::to_vec(fields) {
                self.bytes = encoded.into();
            }
        }
    }

    /// The bytes to forward.
    pub(super) fn bytes(&self) -> Bytes {
        self.bytes.clone()
    }

    pub(super) fn json(&self) -> Option<&Value> {
        self.json.as_ref()
    }

    /// Put `json` in place of the parsed request, which this returns. The text stays.
    pub(super) fn replace_json(&mut self, json: Value) -> Option<Value> {
        self.json.replace(json)
    }

    /// Its share of the memory for parsed requests.
    pub(super) fn held_bytes(&self) -> usize {
        self.memory
            .as_ref()
            .map_or(0, |held| held.num_permits() * 1024)
    }

    /// The JSON to archive, with its share of the memory.
    pub(super) fn into_archive(self) -> (Value, Option<OwnedSemaphorePermit>) {
        (self.json.unwrap_or(Value::Null), self.memory)
    }

    /// Whether the request refers to something only the provider it was written for has stored.
    pub(super) fn uses_stored_state(&self) -> bool {
        let field = |name| self.json.as_ref().and_then(|json| json.get(name));
        field("prompt").is_some_and(Value::is_object)
            || ["previous_response_id", "conversation"]
                .into_iter()
                .any(|name| field(name).is_some_and(|value| !value.is_null()))
    }
}

fn is_json(content_type: &str, bytes: &[u8]) -> bool {
    let looks_like_object = bytes
        .iter()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|b| *b == b'{');
    looks_like_object || content_type.to_ascii_lowercase().contains("json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_request_waits_for_room_and_a_dense_one_is_refused() -> Result<(), GatewayError> {
        let memory = RequestMemory::default();
        let dense = |objects| Body::from(format!("[{}0]", r#"{"":0},"#.repeat(objects)));
        let refused = memory.read_batch(dense(100_000)).await;
        assert!(matches!(refused, Err(GatewayError::TooLarge(_))));

        let first = memory.read_batch(dense(60_000)).await?;
        let second = memory.read_batch(dense(60_000)).await?;
        let third = memory.read_batch(dense(60_000));
        tokio::pin!(third);
        let waited = tokio::time::timeout(Duration::from_millis(50), &mut third).await;
        assert!(waited.is_err());
        // One held room and the other is queued for it, but a small request passes both.
        let small = async || {
            let read = memory.read_batch(dense(129));
            tokio::time::timeout(Duration::from_millis(50), read).await
        };
        let mut held = Vec::new();
        while let Ok(read) = small().await {
            held.push(read?);
        }
        // Small requests have a limit too, which they share only with each other.
        assert_eq!(held.len(), 512);
        held.pop();
        assert!(small().await.is_ok());
        drop(first);
        third.await?;
        drop(second);
        Ok(())
    }

    #[tokio::test]
    async fn a_body_that_breaks_off_is_not_called_too_large() {
        let parts = [
            Ok(Bytes::from_static(b"{")),
            Err(std::io::Error::from(std::io::ErrorKind::ConnectionReset)),
        ];
        let body = Body::from_stream(futures_util::stream::iter(parts));
        let read = read_body(body).await;
        assert!(matches!(read, Err(GatewayError::BadRequest(_))), "{read:?}");
    }

    #[tokio::test]
    async fn a_renamed_model_leaves_the_rest_of_the_request_as_it_was() -> Result<(), GatewayError>
    {
        let request = |model: &str| {
            format!(
                r#"{{"schema":{{"reasoning":{{}},"answer":{{}}}},"model":"{model}","b":1,"a":2}}"#
            )
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            "content-type",
            axum::http::HeaderValue::from_static("application/json"),
        );
        let mut body =
            InboundBody::parse(&headers, request("fast").into(), &RequestMemory::default()).await?;
        body.rename_model("gpt-6-luna");
        assert_eq!(body.bytes(), request("gpt-6-luna"));
        Ok(())
    }
}
