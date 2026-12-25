//! What parsed JSON takes in memory, which can be many times the size of its text.

use serde_json::Value;

/// What `value` holds on the heap, its text included.
///
/// This follows how `serde_json` keeps objects with `preserve_order`: an array of entries and a
/// hash table of their positions, both sized by the number of slots in the table.
pub(crate) fn value_bytes(value: &Value) -> usize {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => 0,
        Value::String(text) => text.capacity(),
        Value::Array(items) => {
            items.capacity() * size_of::<Value>() + items.iter().map(value_bytes).sum::<usize>()
        }
        Value::Object(fields) => {
            let inner = |(key, value): (&String, &Value)| key.capacity() + value_bytes(value);
            object_bytes(fields.len()) + fields.iter().map(inner).sum::<usize>()
        }
    }
}

/// What an object with this many fields takes besides its keys and values.
pub(super) fn object_bytes(fields: usize) -> usize {
    /// The hash of the key, the key and the value.
    const ENTRY_BYTES: usize = size_of::<u64>() + size_of::<String>() + size_of::<Value>();
    /// A position and one byte to find it.
    const SLOT_BYTES: usize = size_of::<usize>() + 1;
    /// The table ends with one group of extra bytes.
    const GROUP_BYTES: usize = 16;
    let (entries, slots) = match fields {
        0 => return 0,
        1..=3 => (3, 4),
        4..=7 => (7, 8),
        // One slot in eight stays free.
        _ => {
            let slots = (fields * 8).div_ceil(7).next_power_of_two();
            (slots / 8 * 7, slots)
        }
    };
    entries * ENTRY_BYTES + slots * SLOT_BYTES + GROUP_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fails if `serde_json` or its features change how values are kept.
    #[test]
    fn the_estimate_matches_what_is_allocated() -> Result<(), serde_json::Error> {
        let object = |fields: usize| {
            let fields: Vec<_> = (0..fields).map(|n| format!(r#""k{n}":1"#)).collect();
            format!("{{{}}}", fields.join(","))
        };
        let mut items: Vec<_> = [0, 1, 3, 4, 7, 8, 12, 14, 15, 28, 29, 60, 500]
            .map(object)
            .into();
        items.extend(["1", r#""text""#, "[]", "[1,[2]]"].map(str::to_owned));
        items
            .push(r#"{"role":"user","content":[{"type":"text","text":"Hello there"}]}"#.to_owned());
        for item in items {
            let text = format!("[{}]", vec![item.as_str(); 1000].join(","));
            let mut parsed = Ok(Value::Null);
            let allocated = allocation_counter::measure(|| parsed = serde_json::from_str(&text));
            let actual = usize::try_from(allocated.bytes_current).unwrap_or_default();
            let estimate = value_bytes(&parsed?);
            assert!(
                estimate.abs_diff(actual) * 20 <= actual,
                "{estimate} for {actual}: {item:.60}"
            );
        }
        Ok(())
    }
}
