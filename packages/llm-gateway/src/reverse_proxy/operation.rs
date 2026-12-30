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

    /// Whether the request targets a plain moderation endpoint (no path tricks), which incurs no
    /// upstream fee on OpenAI even when no explicit model is named in the body.
    pub(super) fn is_zero_cost_moderation(self, method: &Method, rest: &str) -> bool {
        method == Method::POST
            && self == Self::Moderations
            && is_plain_path(rest)
            && resource(rest) == ["moderations"]
    }

    /// Whether a request runs a model, so that it creates spend and must name what it runs. An
    /// endpoint this gateway does not know is assumed to.
    pub(super) fn runs_model(self, method: &Method, rest: &str) -> bool {
        if method != Method::POST {
            return false;
        }
        if !is_plain_path(rest) {
            return true;
        }
        let path = resource(rest);
        match self {
            Self::CountTokens | Self::Models | Self::Files => false,
            // Cancelling a background response returns it, usage included.
            Self::Responses => !matches!(path[..], [_, _, "cancel"] | [_, "input_tokens"]),
            // Editing a stored completion's metadata also returns its usage.
            Self::ChatCompletions => !matches!(path[..], ["chat", "completions", _]),
            Self::Other(_) => !matches!(
                path[..],
                ["batches", _, "cancel"]
                    | [
                        "uploads" | "vector_stores" | "containers" | "conversations",
                        ..
                    ]
            ),
            _ => true,
        }
    }
}

/// Whether `rest` reaches the upstream as written. Anything a URL parser would treat specially
/// could make the upstream see a different endpoint from the one inferred here.
pub(super) fn is_plain_path(rest: &str) -> bool {
    rest.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-._~/:@".contains(&b))
        && !rest.split('/').any(|part| part == "." || part == "..")
}

/// The path segments after any API prefix, such as `openai/v1` or `upload/v1beta`.
fn resource(rest: &str) -> Vec<&str> {
    let is_prefix = |part: &str| {
        matches!(part, "" | "openai" | "upload")
            || part
                .strip_prefix('v')
                .is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit()))
    };
    rest.split('/').skip_while(|part| is_prefix(part)).collect()
}

/// Whether `rest` is `name` or something below it.
fn is_collection(rest: &str, name: &str) -> bool {
    !rest.contains(':') && resource(rest).first() == Some(&name)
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
            (Method::POST, "v1/batches", "post", true),
            (Method::POST, "v1/batches/b_1/cancel", "post", false),
            (Method::POST, "v1/responses/r_1/cancel", "responses", false),
            (
                Method::POST,
                "v1/responses/input_tokens",
                "responses",
                false,
            ),
            (Method::POST, "v1/responses/compact", "responses", true),
            (Method::GET, "v1/responses/r_1", "responses", false),
            (
                Method::POST,
                "v1/chat/completions/c_1",
                "chat.completions",
                false,
            ),
            (Method::POST, "openai/v1/files", "files", false),
            (Method::POST, "upload/v1beta/files", "files", false),
            (Method::POST, "v1/uploads/u_1/parts", "post", false),
            (Method::POST, "v1/threads/runs", "post", true),
            (Method::POST, "v1/files/../batches", "files", true),
            (Method::POST, "v1/files/%2e%2e/batches", "files", true),
            (
                Method::POST,
                "v1/responses?x=/r_1/cancel",
                "responses",
                true,
            ),
        ] {
            let operation = Operation::infer(&method, path);
            assert_eq!(operation.as_str(), name, "{path}");
            assert_eq!(operation.runs_model(&method, path), runs_model, "{path}");
        }
    }

    #[test]
    fn recognizes_only_plain_post_moderation_paths_as_zero_cost_endpoints() {
        for (method, path, expected) in [
            (Method::POST, "v1/moderations", true),
            (Method::POST, "openai/v1/moderations", true),
            (Method::GET, "v1/moderations", false),
            (Method::POST, "v1/moderations/../chat/completions", false),
            (Method::POST, "v1/moderations/%2e%2e/responses", false),
            (Method::POST, "v1/moderations/extra", false),
            (Method::POST, "v1/chat/completions", false),
        ] {
            let operation = Operation::infer(&method, path);
            assert_eq!(
                operation.is_zero_cost_moderation(&method, path),
                expected,
                "{method} {path}"
            );
        }
    }
}
