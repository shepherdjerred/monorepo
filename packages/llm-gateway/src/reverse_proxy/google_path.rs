//! The model a Google API path names.

use super::operation::is_plain_path;

pub(super) fn extract_google_path_model(rest: &str) -> Option<String> {
    if !is_plain_path(rest) {
        return None;
    }
    let idx = rest.find("models/")?;
    let after = &rest[idx + "models/".len()..];
    let model = after.split(':').next()?.trim();
    if model.is_empty() {
        None
    } else {
        Some(model.to_owned())
    }
}

pub(super) fn rewrite_google_path_model(rest: &str, new_model: &str) -> String {
    let Some(idx) = rest.find("models/") else {
        return rest.to_owned();
    };
    let prefix = &rest[..idx + "models/".len()];
    let after = &rest[idx + "models/".len()..];
    match after.find(':') {
        Some(colon) => format!("{prefix}{new_model}{}", &after[colon..]),
        None => format!("{prefix}{new_model}"),
    }
}
