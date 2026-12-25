//! What parsed JSON costs in memory, which can be 70 times the size of its text.
//!
//! Bodies come from clients, so their structure is measured before a tree is built from them.

use super::value_memory::object_bytes;
use memchr::memchr2;
use serde_json::{Value, json};

/// Most structure a body may have and still be parsed. A coding session of 8 MiB has about
/// 8 MiB. Within the limit are 2 MiB of the shortest messages, or 0.5 MiB of one-field objects.
pub(crate) const MAX_STRUCTURE_BYTES: usize = 32 * 1024 * 1024;

/// `serde_json` refuses anything nested deeper, so nothing below it is built.
const MAX_DEPTH: usize = 128;

/// An object or array whose end has not been read.
struct Container {
    is_object: bool,
    /// The fields or items that began so far.
    entries: usize,
}

impl Container {
    /// What it takes besides its keys and the text of its strings.
    fn bytes(&self) -> usize {
        if self.is_object {
            object_bytes(self.entries)
        } else if self.entries == 0 {
            0
        } else {
            // The items are added one by one, and the room for them doubles.
            self.entries.next_power_of_two().max(4) * size_of::<Value>()
        }
    }
}

/// What a tree built from `json` takes besides its keys and the text of its strings.
pub(crate) fn structure_bytes(json: &[u8]) -> usize {
    let mut total = 0_usize;
    let mut open: Vec<Container> = Vec::new();
    let mut rest = json;
    while let Some((byte, after)) = rest.split_first() {
        rest = after;
        if byte.is_ascii_whitespace() {
            continue;
        }
        let ends = matches!(byte, b'}' | b']');
        if let Some(container) = open.last_mut() {
            // The first item needs no comma before it.
            let begins = if container.is_object {
                *byte == b':'
            } else {
                *byte == b',' || (container.entries == 0 && !ends)
            };
            container.entries += usize::from(begins);
        }
        match byte {
            b'{' | b'[' if open.len() == MAX_DEPTH => break,
            b'{' | b'[' => open.push(Container {
                is_object: *byte == b'{',
                entries: 0,
            }),
            b'"' => rest = after_string(after),
            _ if ends => total += open.pop().map_or(0, |container| container.bytes()),
            _ => {}
        }
    }
    total + open.iter().map(Container::bytes).sum::<usize>()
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
    use super::super::value_memory::value_bytes;
    use super::*;

    #[test]
    fn strings_have_no_structure() {
        let empty = structure_bytes(br#"["",""]"#);
        assert_eq!(empty, 4 * size_of::<Value>());
        for text in [r#"["{[,:","\"{,"]"#, r#"["\\",",\\\""]"#] {
            assert_eq!(structure_bytes(text.as_bytes()), empty, "{text}");
        }
        assert_eq!(structure_bytes(br#""{\"#), 0);
    }

    #[test]
    fn a_body_that_is_cut_off_or_nested_too_deep_still_counts() {
        let whole = structure_bytes(br#"[{"a":[1]}]"#);
        assert_eq!(structure_bytes(br#"[{"a":[1"#), whole);
        let deep = |depth| structure_bytes("[".repeat(depth).as_bytes());
        assert_eq!(deep(MAX_DEPTH + 1), deep(1_000_000));
        assert!(serde_json::from_str::<Value>(&"[".repeat(MAX_DEPTH + 1)).is_err());
    }

    /// Fails if `serde_json` or its features change how values are kept.
    #[test]
    fn the_estimate_matches_what_is_allocated() -> Result<(), serde_json::Error> {
        let object = |fields: usize| {
            let fields: Vec<_> = (0..fields).map(|n| format!(r#""{n}": 0"#)).collect();
            format!("{{ {} }}", fields.join(", "))
        };
        let list = |item: &str, count| format!("[{}]", vec![item; count].join(","));
        let message = r#"{"role":"user","content":[{"type":"text","text":"Hello there"}]}"#;
        for text in [
            list("{}", 5000),
            list("[]", 5000),
            list(r#"{"":0}"#, 5000),
            list(&object(2), 5000),
            list(&object(5), 5000),
            list(&object(60), 500),
            object(5000),
            list("0", 4097),
            list("0", 8192),
            list("[ 0 ]", 5000),
            list("[0,0,0,0,0]", 5000),
            list(message, 5000),
            "[".repeat(100) + &"]".repeat(100),
        ] {
            let mut tree = Ok(Value::Null);
            let allocated = allocation_counter::measure(|| tree = serde_json::from_str(&text));
            let actual = usize::try_from(allocated.bytes_current).unwrap_or_default();
            let tree = tree?;
            let strings = value_bytes(&tree) - structure_bytes(tree.to_string().as_bytes());
            let estimate = structure_bytes(text.as_bytes()) + strings;
            assert!(
                estimate.abs_diff(actual) * 50 <= actual,
                "{estimate} for {actual}: {text:.60}"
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
