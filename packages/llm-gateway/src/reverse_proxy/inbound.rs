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
        Ok(Self { bytes, json, form })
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

    /// The JSON to archive.
    pub(super) fn into_json(self) -> Value {
        self.json.unwrap_or(Value::Null)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_renamed_model_leaves_the_rest_of_the_request_as_it_was() -> Result<(), GatewayError> {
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
        let mut body = InboundBody::parse(&headers, request("fast").into())?;
        body.rename_model("gpt-6-luna");
        assert_eq!(body.bytes(), request("gpt-6-luna"));
        Ok(())
    }
}
