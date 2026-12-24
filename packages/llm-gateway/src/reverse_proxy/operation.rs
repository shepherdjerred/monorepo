//! What a proxied request asks a provider to do, inferred from its method and path.

use axum::http::Method;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Operation {
    ChatCompletions,
    Responses,
    Messages,
    CountTokens,
    GenerateContent,
    Embeddings,
    Decisions,
    Transcriptions,
    Translations,
    Speech,
    Moderations,
    Images,
    Models,
    Files,
    /// An endpoint this gateway does not model, named by its method.
    Other(&'static str),
}

impl Operation {
    pub(super) fn infer(method: &Method, rest: &str) -> Self {
        let has = |part: &str| rest.contains(part);
        if has("count_tokens") || has(":countTokens") {
            Self::CountTokens
        } else if has("chat/completions") {
            Self::ChatCompletions
        } else if has("responses") {
            Self::Responses
        } else if has("messages") {
            Self::Messages
        } else if has(":generateContent") || has(":streamGenerateContent") {
            Self::GenerateContent
        } else if has("embeddings") {
            Self::Embeddings
        } else if has("decisions") {
            Self::Decisions
        } else if has("audio/transcriptions") {
            Self::Transcriptions
        } else if has("audio/translations") {
            Self::Translations
        } else if has("audio/speech") {
            Self::Speech
        } else if has("moderations") {
            Self::Moderations
        } else if has("images/") {
            Self::Images
        } else if is_collection(rest, "models") {
            Self::Models
        } else if is_collection(rest, "files") {
            Self::Files
        } else {
            Self::Other(method_name(method))
        }
    }

    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::ChatCompletions => "chat.completions",
            Self::Responses => "responses",
            Self::Messages => "messages",
            Self::CountTokens => "count_tokens",
            Self::GenerateContent => "generateContent",
            Self::Embeddings => "embeddings",
            Self::Decisions => "decisions",
            Self::Transcriptions => "audio.transcriptions",
            Self::Translations => "audio.translations",
            Self::Speech => "audio.speech",
            Self::Moderations => "moderations",
            Self::Images => "images",
            Self::Models => "models",
            Self::Files => "files",
            Self::Other(name) => name,
        }
    }

    pub(super) const fn is_transcription(self) -> bool {
        matches!(self, Self::Transcriptions | Self::Translations)
    }

    /// Whether the endpoint names its model in the request body, multipart included.
    pub(super) const fn requires_model(self) -> bool {
        matches!(
            self,
            Self::Transcriptions | Self::Translations | Self::Images
        )
    }

    /// Whether a request runs a model, so that a missing price is a gap rather than expected.
    pub(super) fn runs_model(self, method: &Method) -> bool {
        method == Method::POST && !matches!(self, Self::CountTokens | Self::Models | Self::Files)
    }
}

/// Whether `rest` is `name` or something below it, after an optional version segment.
fn is_collection(rest: &str, name: &str) -> bool {
    !rest.contains(':')
        && rest
            .split('/')
            .filter(|s| !s.is_empty())
            .take(2)
            .any(|s| s == name)
}

fn method_name(method: &Method) -> &'static str {
    match method.as_str() {
        "GET" => "get",
        "POST" => "post",
        "PUT" => "put",
        "PATCH" => "patch",
        "DELETE" => "delete",
        "HEAD" => "head",
        "OPTIONS" => "options",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_endpoints_and_knows_which_run_a_model() {
        for (method, path, name, runs_model) in [
            (
                Method::POST,
                "v1/chat/completions",
                "chat.completions",
                true,
            ),
            (
                Method::POST,
                "openai/v1/chat/completions",
                "chat.completions",
                true,
            ),
            (Method::POST, "v1/messages", "messages", true),
            (
                Method::POST,
                "v1/messages/count_tokens",
                "count_tokens",
                false,
            ),
            (
                Method::POST,
                "v1beta/models/g:streamGenerateContent",
                "generateContent",
                true,
            ),
            (
                Method::POST,
                "v1beta/models/g:countTokens",
                "count_tokens",
                false,
            ),
            (Method::POST, "v1beta/models/g:embedContent", "post", true),
            (Method::GET, "v1beta/models", "models", false),
            (Method::GET, "v1/models/gpt-6-luna", "models", false),
            (Method::POST, "v1/files", "files", false),
            (Method::POST, "v1/decisions", "decisions", true),
            (
                Method::POST,
                "v1/audio/translations",
                "audio.translations",
                true,
            ),
            (Method::POST, "v1/images/edits", "images", true),
            (Method::DELETE, "v1/responses/resp_1", "responses", false),
            (Method::GET, "v1/batches", "get", false),
        ] {
            let operation = Operation::infer(&method, path);
            assert_eq!(operation.as_str(), name, "{path}");
            assert_eq!(operation.runs_model(&method), runs_model, "{path}");
        }
    }
}
