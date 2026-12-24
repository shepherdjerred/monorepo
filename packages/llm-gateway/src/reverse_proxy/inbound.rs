//! A client's request body: the model it names, how to rename it, and what it says about usage.

use super::audio_length;
use super::multipart::{FormIndex, is_multipart};
use super::operation::Operation;
use crate::types::{GatewayError, NormalizedUsage};
use axum::body::Bytes;
use axum::http::HeaderMap;
use serde_json::Value;

pub(super) struct InboundBody {
    bytes: Bytes,
    json: Option<Value>,
    form: Option<FormIndex>,
    is_multipart: bool,
}

impl InboundBody {
    pub(super) fn parse(headers: &HeaderMap, bytes: Bytes) -> Result<Self, GatewayError> {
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
        let json = if is_multipart {
            None
        } else {
            parse_json(content_type, &bytes)
        };
        Ok(Self {
            bytes,
            json,
            form,
            is_multipart,
        })
    }

    pub(super) fn model(&self) -> Option<&str> {
        match &self.form {
            Some(form) => form.model.as_ref().map(|(model, _)| model.as_str()),
            None => self.json.as_ref()?.get("model")?.as_str(),
        }
    }

    /// Whether this is a form for `operation` whose model could not be read, so that no rule about
    /// models can be applied to it.
    pub(super) fn hides_model(&self, operation: Operation) -> bool {
        self.is_multipart && operation.requires_model() && self.model().is_none()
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

    /// The bytes to forward and the JSON to archive.
    pub(super) fn into_parts(self) -> (Bytes, Value) {
        (self.bytes, self.json.unwrap_or(Value::Null))
    }
}

fn parse_json(content_type: &str, bytes: &[u8]) -> Option<Value> {
    let looks_like_object = bytes
        .iter()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|b| *b == b'{');
    if !looks_like_object && !content_type.to_ascii_lowercase().contains("json") {
        return None;
    }
    serde_json::from_slice(bytes).ok()
}
