//! What parsed JSON costs in memory, which can be a hundred times the size of its text.
//!
//! Bodies come from clients, so their structure is measured before a tree is built from them.

use memchr::memchr2;
use serde_json::{Value, json};

/// Most structure a body may have and still be parsed. A real session of 8 MiB has about 3 MiB.
pub(crate) const MAX_STRUCTURE_BYTES: usize = 32 * 1024 * 1024;

/// `serde_json` puts the first eleven fields of an object in one node, however few there are.
const OBJECT_BYTES: usize = 680;
const OBJECT_FIELDS: usize = 11;
/// The first allocation of an array has room for four values.
const ARRAY_BYTES: usize = 160;
/// One more field or item, counting the spare room of what it is in.
const VALUE_BYTES: usize = 64;

/// At most what a tree built from `json` takes besides the text of its strings.
pub(crate) fn structure_bytes(json: &[u8]) -> usize {
    let mut total = 0_usize;
    let mut rest = json;
    while let Some((byte, after)) = rest.split_first() {
        rest = after;
        total = total.saturating_add(match byte {
            b'{' => OBJECT_BYTES,
            b'[' => ARRAY_BYTES,
            b',' | b':' => VALUE_BYTES,
            b'"' => {
                rest = after_string(after);
                0
            }
            _ => 0,
        });
    }
    total
}

fn after_string(mut rest: &[u8]) -> &[u8] {
    while let Some(at) = memchr2(b'"', b'\\', rest) {
        let is_end = rest.get(at) == Some(&b'"');
        rest = rest.get(at + if is_end { 1 } else { 2 }..).unwrap_or(&[]);
        if is_end {
            return rest;
        }
    }
    &[]
}

/// What a tree takes, its strings included.
pub(crate) fn value_bytes(value: &Value) -> usize {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => 0,
        Value::String(text) => text.capacity(),
        Value::Array(items) => {
            items.capacity() * size_of::<Value>() + items.iter().map(value_bytes).sum::<usize>()
        }
        Value::Object(fields) => {
            let nodes = fields.len().div_ceil(OBJECT_FIELDS / 2 + 1);
            let nodes = if fields.len() > OBJECT_FIELDS {
                nodes
            } else {
                1
            };
            let inner = |(key, value): (&String, &Value)| key.capacity() + value_bytes(value);
            nodes * OBJECT_BYTES + fields.iter().map(inner).sum::<usize>()
        }
    }
}

/// What the archive holds instead of a body that is too large to parse.
pub(crate) fn unparsed(body: &[u8]) -> Value {
    // JSON and event streams have no other control characters, and each would be stored as six.
    let is_text = !body
        .iter()
        .any(|byte| byte.is_ascii_control() && !byte.is_ascii_whitespace());
    let text = std::str::from_utf8(body).ok().filter(|_| is_text);
    json!({ "unparsed": true, "bytes": body.len(), "text": text })
}

pub(crate) fn is_unparsed(body: &Value) -> bool {
    body["unparsed"] == true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_have_no_structure() {
        let empty = structure_bytes(br#"["",""]"#);
        assert_eq!(empty, ARRAY_BYTES + VALUE_BYTES);
        for text in [r#"["{[,:","\"{,"]"#, r#"["\\",",\\\""]"#] {
            assert_eq!(structure_bytes(text.as_bytes()), empty, "{text}");
        }
        assert_eq!(structure_bytes(br#""{\"#), 0);
    }

    #[test]
    fn the_estimate_covers_the_tree() -> Result<(), serde_json::Error> {
        let fields: Vec<_> = (0..5000).map(|n| format!(r#""{n}":0"#)).collect();
        for text in [
            r#"[{"":0},{"":0},{"":0},{"":0}]"#.to_owned(),
            format!("{{{}}}", fields.join(",")),
            format!("[{}[0]]", "[0],".repeat(5000)),
            format!("[{}0]", "0,".repeat(5000)),
        ] {
            let tree = serde_json::from_str::<Value>(&text)?;
            let (estimate, actual) = (structure_bytes(text.as_bytes()), value_bytes(&tree));
            assert!(
                (actual..actual * 4).contains(&(estimate + text.len())),
                "{estimate} for {actual}: {text:.40}"
            );
        }
        Ok(())
    }

    #[test]
    fn text_that_would_grow_in_the_archive_is_left_out() {
        assert_eq!(unparsed(b"{\n}")["text"], "{\n}");
        assert_eq!(unparsed(b"\x01")["text"], Value::Null);
        assert_eq!(unparsed(b"\xff")["bytes"], 1);
    }
}
