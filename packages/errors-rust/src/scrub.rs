//! Removes credentials from error reports and keeps everything else.
//!
//! The policy is that of `packages/errors-config/src/scrub.ts`, and
//! `packages/errors-config/contracts/scrub-cases.json` holds the cases that
//! every language's copy must pass.

use regex::Regex;
use sentry::protocol::Value;
use std::borrow::Cow;
use std::sync::LazyLock;

/// What replaces a credential.
pub const REDACTED: &str = "[REDACTED]";
const MAX_TEXT_BYTES: usize = 8192;
const MAX_DEPTH: usize = 8;

/// `\w` and `-`, ASCII only as in JavaScript.
const W: &str = "[0-9A-Za-z_-]";
const B: &str = r"(?-u:\b)";

struct Rules {
    secret_key: Regex,
    assigned_name: Regex,
    text: Vec<(Regex, String)>,
}

/// A pattern that does not compile makes every text `[REDACTED]`; the tests
/// compile them all.
static RULES: LazyLock<Result<Rules, regex::Error>> = LazyLock::new(compile);

fn compile() -> Result<Rules, regex::Error> {
    let rules = [
        (
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\z)"
                .to_owned(),
            REDACTED.to_owned(),
        ),
        (
            format!(
                r"(?i)(?:https?://)?(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/[0-9]+/{W}+"
            ),
            REDACTED.to_owned(),
        ),
        (
            format!("{B}(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-){W}{{10,}}"),
            REDACTED.to_owned(),
        ),
        (format!("{B}sk-{W}{{16,}}"), REDACTED.to_owned()),
        (format!("{B}AKIA[0-9A-Z]{{16}}{B}"), REDACTED.to_owned()),
        (
            format!(r"{B}eyJ{W}{{8,}}\.{W}{{8,}}\.{W}+"),
            REDACTED.to_owned(),
        ),
        // A known scheme has one credential; any other value runs to the end of
        // the line.
        (
            format!(
                r#"(?i){B}((?:proxy-)?authorization(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?)(?:((?:bearer|basic|token)\s+)[^\s"',}}\\]+|[^\n\r"',}}\\]+)"#
            ),
            format!("${{1}}${{2}}{REDACTED}"),
        ),
        (
            format!(r#"(?i){B}((?:set-)?cookie["']?:)[^\n\r]+"#),
            format!("${{1}} {REDACTED}"),
        ),
        (
            format!("{B}Bearer [0-9A-Za-z_.+/=-]+"),
            format!("Bearer {REDACTED}"),
        ),
        // user:password@host
        (r#"://[^\s/@"'?#]+@"#.to_owned(), format!("://{REDACTED}@")),
    ];
    Ok(Rules {
        secret_key: Regex::new(
            "(?i)(?:^|[_-])(?:authorization|cookies?|dsn)$|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)$",
        )?,
        assigned_name: Regex::new(&format!(
            r#"({W}+)((?:\\*["'])?)([ \t]{{0,8}}[:=][ \t]{{0,8}})"#
        ))?,
        text: rules
            .into_iter()
            .map(|(pattern, replacement)| Ok((Regex::new(&pattern)?, replacement)))
            .collect::<Result<_, regex::Error>>()?,
    })
}

/// Whether a field with this name holds a credential.
#[must_use]
pub fn is_secret_key(key: &str) -> bool {
    RULES
        .as_ref()
        .map_or(true, |rules| rules.secret_key.is_match(key))
}

/// The quote that opens a value, with the backslashes JSON inside JSON adds.
fn opening_quote(rest: &str) -> &str {
    let slashes = rest.bytes().take_while(|&byte| byte == b'\\').count();
    match rest.as_bytes().get(slashes) {
        Some(b'"' | b'\'') => &rest[..=slashes],
        _ => "",
    }
}

/// The length of a quoted value with its closing quote, or of the rest of its
/// line when it was cut off.
fn quoted_length(rest: &str, quote: &str) -> usize {
    let closing = rest.match_indices(quote).find(|(end, _)| {
        let slashes = rest.as_bytes()[..*end]
            .iter()
            .rev()
            .take_while(|&&byte| byte == b'\\')
            .count();
        slashes % 2 == 0
    });
    match closing {
        Some((end, _)) => end + quote.len(),
        None => rest.find('\n').unwrap_or(rest.len()),
    }
}

fn parameter_length(rest: &str) -> usize {
    rest.find(|c: char| c.is_whitespace() || "\"'&#".contains(c))
        .unwrap_or(rest.len())
}

/// An object or list is looked inside instead, and `null` or `true` says
/// nothing.
fn plain_length(rest: &str) -> usize {
    if rest.starts_with(['{', '}', '[', ']', '\\']) {
        return 0;
    }
    let word = rest
        .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .unwrap_or(rest.len());
    if matches!(&rest[..word], "null" | "undefined" | "true" | "false") {
        return 0;
    }
    rest.find(|c: char| c.is_whitespace() || "\"',}".contains(c))
        .unwrap_or(rest.len())
}

fn value_length(rest: &str, quote: &str, is_parameter: bool) -> usize {
    if !quote.is_empty() {
        quote.len() + quoted_length(&rest[quote.len()..], quote)
    } else if is_parameter {
        parameter_length(rest)
    } else {
        plain_length(rest)
    }
}

fn is_secret_name(rules: &Rules, name: &str, is_parameter: bool) -> bool {
    let name = name.to_ascii_lowercase();
    // The header rule has done authorization.
    !name.ends_with("authorization")
        && (rules.secret_key.is_match(&name)
            || (is_parameter && matches!(name.as_str(), "sig" | "key" | "code" | "t")))
}

/// `name=value`, `name: "value"`, `"name":"value"` and `?name=value`. A plain
/// name is passed over without its value, because the value can hold another
/// assignment: `error: PASSWORD=x`.
fn scrub_assignments(rules: &Rules, text: &str) -> String {
    let mut scrubbed = String::with_capacity(text.len());
    let mut copied = 0;
    let mut from = 0;
    while let Some(found) = rules.assigned_name.captures_at(text, from) {
        let (_, [name, name_quote, separator]) = found.extract();
        let start = found.get_match().end();
        from = start;
        let is_parameter = text[..found.get_match().start()].ends_with(['?', '&']);
        if !is_secret_name(rules, name, is_parameter) {
            continue;
        }
        let rest = &text[start..];
        let quote = opening_quote(rest);
        // "Unexpected token: x" is a parser talking.
        if quote.is_empty()
            && name_quote.is_empty()
            && separator.contains(':')
            && name.eq_ignore_ascii_case("token")
        {
            continue;
        }
        let length = value_length(rest, quote, is_parameter);
        if length == 0 {
            continue;
        }
        scrubbed.push_str(&text[copied..start]);
        scrubbed.push_str(quote);
        scrubbed.push_str(REDACTED);
        scrubbed.push_str(quote);
        copied = start + length;
        from = copied;
    }
    scrubbed.push_str(&text[copied..]);
    scrubbed
}

/// Remove credentials from free text and cut it to 8 KiB.
#[must_use]
pub fn scrub_text(text: &str) -> String {
    let Ok(rules) = RULES.as_ref() else {
        return REDACTED.to_owned();
    };
    let mut scrubbed = if text.len() > MAX_TEXT_BYTES {
        let end = (0..=MAX_TEXT_BYTES)
            .rev()
            .find(|&end| text.is_char_boundary(end))
            .unwrap_or(0);
        format!("{}… [truncated]", &text[..end])
    } else {
        text.to_owned()
    };
    for (secret, replacement) in &rules.text {
        if let Cow::Owned(changed) = secret.replace_all(&scrubbed, replacement) {
            scrubbed = changed;
        }
    }
    scrub_assignments(rules, &scrubbed)
}

/// Copy a JSON value with credentials removed by key and by content.
#[must_use]
pub fn scrub_value(value: &Value) -> Value {
    scrub_nested(value, 0)
}

fn scrub_nested(value: &Value, depth: usize) -> Value {
    match value {
        Value::String(text) => Value::from(scrub_text(text)),
        Value::Array(_) | Value::Object(_) if depth >= MAX_DEPTH => Value::from("[truncated]"),
        Value::Array(items) => items
            .iter()
            .map(|item| scrub_nested(item, depth + 1))
            .collect(),
        Value::Object(fields) => fields
            .iter()
            .map(|(key, inner)| {
                let inner = if is_secret_key(key) {
                    Value::from(REDACTED)
                } else {
                    scrub_nested(inner, depth + 1)
                };
                (key.clone(), inner)
            })
            .collect(),
        Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::{RULES, is_secret_key, scrub_assignments, scrub_text, scrub_value};
    use sentry::protocol::Value;
    use std::error::Error;

    fn shared_cases() -> Result<Value, Box<dyn Error>> {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../errors-config/contracts/scrub-cases.json"
        );
        Ok(serde_json::from_str(&std::fs::read_to_string(path)?)?)
    }

    fn list<'a>(cases: &'a Value, pointer: &str) -> Result<&'a Vec<Value>, Box<dyn Error>> {
        cases
            .pointer(pointer)
            .and_then(Value::as_array)
            .filter(|items| !items.is_empty())
            .ok_or_else(|| format!("no cases at {pointer}").into())
    }

    fn text<'a>(case: &'a Value, field: &str) -> Result<&'a str, Box<dyn Error>> {
        case.get(field)
            .and_then(Value::as_str)
            .ok_or_else(|| format!("case without {field}: {case}").into())
    }

    #[test]
    fn passes_the_shared_cases() -> Result<(), Box<dyn Error>> {
        assert!(RULES.is_ok(), "{:?}", RULES.as_ref().err());
        let cases = shared_cases()?;
        for case in list(&cases, "/text")? {
            let output = text(case, "output")?;
            assert_eq!(scrub_text(text(case, "input")?), output, "{case}");
            assert_eq!(scrub_text(output), output, "not stable: {case}");
        }
        for (pointer, secret) in [("/keys/secret", true), ("/keys/plain", false)] {
            for key in list(&cases, pointer)? {
                let key = key.as_str().ok_or("a key is not text")?;
                assert_eq!(is_secret_key(key), secret, "{key}");
            }
        }
        Ok(())
    }

    #[test]
    fn cuts_long_text_between_characters() {
        let scrubbed = scrub_text(&"é".repeat(5000));
        assert!(scrubbed.ends_with("é… [truncated]"));
        assert!(scrubbed.len() < 8300);
        assert!(!scrub_text(&format!("password=\"{}\"", "a".repeat(9000))).contains("aaa"));
    }

    #[test]
    fn scans_hostile_text_once() -> Result<(), Box<dyn Error>> {
        let rules = RULES.as_ref()?;
        for part in ["a=", "a", "password=\\\"", "token:"] {
            let text = part.repeat(200_000 / part.len());
            assert!(!scrub_assignments(rules, &text).is_empty());
        }
        Ok(())
    }

    #[test]
    fn scrubs_nested_values_and_bounds_their_depth() {
        let mut deep = Value::from("leaf");
        for _ in 0..12 {
            deep = Value::Array(vec![deep]);
        }
        let scrubbed = scrub_value(&serde_json::json!({
            "token": {"any": 1},
            "list": ["Bearer abc", 3, null],
            "deep": deep
        }));
        assert_eq!(scrubbed["token"], "[REDACTED]");
        assert_eq!(
            scrubbed["list"],
            serde_json::json!(["Bearer [REDACTED]", 3, null])
        );
        assert!(scrubbed["deep"].to_string().contains("[truncated]"));
    }
}
