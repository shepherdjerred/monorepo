//! Locates the fields of a `multipart/form-data` body that policy and pricing need.
//!
//! The body is indexed in place rather than decoded, so an alias can be replaced and everything
//! else, uploads included, forwarded byte for byte.

use crate::types::GatewayError;
use memchr::memmem;
use std::ops::Range;

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct FormIndex {
    /// The `model` field and where its value sits in the body.
    pub(super) model: Option<(String, Range<usize>)>,
    /// The content of the `file` part.
    pub(super) file: Option<Range<usize>>,
}

impl FormIndex {
    /// Index `body`, or `None` when it is not a well-formed multipart form.
    pub(super) fn parse(content_type: &str, body: &[u8]) -> Result<Option<Self>, GatewayError> {
        let Some(boundary) = boundary(content_type) else {
            return Ok(None);
        };
        let delimiter = format!("\r\n--{boundary}");
        let mut form = Self::default();
        // The first delimiter has no preceding line break when there is no preamble.
        let opening = delimiter.trim_start();
        let mut at = if body.starts_with(opening.as_bytes()) {
            opening.len()
        } else {
            match memmem::find(body, delimiter.as_bytes()) {
                Some(found) => found + delimiter.len(),
                None => return Ok(None),
            }
        };
        let finder = memmem::Finder::new(delimiter.as_bytes());
        loop {
            let Some(rest) = body.get(at..) else {
                return Ok(None);
            };
            if rest.starts_with(b"--") {
                return Ok(Some(form));
            }
            let Some(line_end) = memmem::find(rest, b"\r\n") else {
                return Ok(None);
            };
            // Search from the line break so that a part without headers is still found.
            let Some(blank) = rest
                .get(line_end..)
                .and_then(|headers| memmem::find(headers, b"\r\n\r\n"))
            else {
                return Ok(None);
            };
            let headers = rest.get(line_end..line_end + blank).unwrap_or_default();
            let start = at + line_end + blank + 4;
            let Some(length) = body.get(start..).and_then(|content| finder.find(content)) else {
                return Ok(None);
            };
            let content = start..start + length;
            form.add_part(headers, content.clone(), body)?;
            at = content.end + delimiter.len();
        }
    }

    fn add_part(
        &mut self,
        headers: &[u8],
        content: Range<usize>,
        body: &[u8],
    ) -> Result<(), GatewayError> {
        match field_name(&String::from_utf8_lossy(headers)).as_deref() {
            Some("model") => {
                if self.model.is_some() {
                    // Which one the provider honours is unknown, so neither can be authorized.
                    return Err(GatewayError::BadRequest(
                        "multipart form has more than one model field".to_owned(),
                    ));
                }
                let value = body.get(content.clone()).unwrap_or_default();
                let model = String::from_utf8_lossy(value).trim().to_owned();
                if !model.is_empty() {
                    self.model = Some((model, content));
                }
            }
            Some("file") => self.file = Some(content),
            _ => {}
        }
        Ok(())
    }
}

pub(super) fn is_multipart(content_type: &str) -> bool {
    content_type
        .trim_start()
        .get(..10)
        .is_some_and(|kind| kind.eq_ignore_ascii_case("multipart/"))
}

fn boundary(content_type: &str) -> Option<String> {
    is_multipart(content_type)
        .then(|| parameter(content_type, "boundary"))
        .flatten()
        .filter(|boundary| !boundary.is_empty())
}

fn field_name(headers: &str) -> Option<String> {
    headers.split("\r\n").find_map(|line| {
        let (header, value) = line.split_once(':')?;
        header
            .trim()
            .eq_ignore_ascii_case("content-disposition")
            .then(|| parameter(value, "name"))
            .flatten()
    })
}

/// The value of a `; name=value` header parameter. Quoted values may contain semicolons.
fn parameter(header: &str, name: &str) -> Option<String> {
    let mut parameters = Vec::new();
    let mut current = String::new();
    let (mut quoted, mut escaped) = (false, false);
    for c in header.chars() {
        if escaped {
            escaped = false;
            current.push(c);
            continue;
        }
        match c {
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ';' if !quoted => parameters.push(std::mem::take(&mut current)),
            _ => current.push(c),
        }
    }
    parameters.push(current);
    parameters.iter().skip(1).find_map(|parameter| {
        let (key, value) = parameter.split_once('=')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_owned())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TYPE: &str = "multipart/form-data; boundary=\"b;1\"";

    fn part(disposition: &str, content: &str) -> String {
        format!("--b;1\r\nContent-Disposition: form-data; {disposition}\r\n\r\n{content}\r\n")
    }

    fn model(body: &str) -> Result<Option<String>, GatewayError> {
        Ok(FormIndex::parse(TYPE, body.as_bytes())?
            .and_then(|form| form.model)
            .map(|(model, _)| model))
    }

    #[test]
    fn finds_model_and_file_ranges() -> Result<(), GatewayError> {
        let body = format!(
            "preamble\r\n{}{}{}--b;1--\r\n",
            part("name=\"file\"; filename=\"x; name=model\"", "\r\n--b;\r\n"),
            part("filename*=x; NAME=model", " whisper-1 "),
            part("name=\"prompt\"", "")
        );
        let form = FormIndex::parse(TYPE, body.as_bytes())?.unwrap_or_default();
        let (name, range) = form.model.unwrap_or_default();
        assert_eq!(name, "whisper-1");
        assert_eq!(body.get(range), Some(" whisper-1 "));
        assert_eq!(form.file.and_then(|r| body.get(r)), Some("\r\n--b;\r\n"));
        Ok(())
    }

    #[test]
    fn refuses_two_models_and_ignores_malformed_bodies() -> Result<(), GatewayError> {
        let two = part("name=\"model\"", "a") + &part("name=\"model\"", "b") + "--b;1--";
        assert!(matches!(model(&two), Err(GatewayError::BadRequest(_))));
        let whole = part("name=\"model\"", "a") + "--b;1--";
        assert_eq!(model(&whole)?.as_deref(), Some("a"));
        for end in 0..whole.len() - 2 {
            assert_eq!(model(&whole[..end])?, None, "cut at {end}");
        }
        assert_eq!(FormIndex::parse("multipart/form-data", b"--b")?, None);
        assert_eq!(FormIndex::parse("application/json", b"{}")?, None);
        Ok(())
    }
}
