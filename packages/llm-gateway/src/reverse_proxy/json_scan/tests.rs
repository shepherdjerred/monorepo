use super::*;
use serde_json::json;

fn scan(chunks: &[&[u8]]) -> Vec<Document> {
    let mut scanner = JsonScanner::default();
    let mut documents = Vec::new();
    for chunk in chunks {
        scanner.feed(chunk, &mut |doc| documents.push(doc));
    }
    scanner.reset(&mut |doc| documents.push(doc));
    documents
}

fn values(chunks: &[&[u8]]) -> Vec<Value> {
    scan(chunks).into_iter().map(Document::into_value).collect()
}

#[test]
fn keeps_only_top_level_accounting_fields_at_any_split() {
    let body = json!({
        "type": "response.completed",
        "output": [{"usage": {"decoy": 1}, "text": "\"usage\":{\\ é }", "model": "decoy"}],
        "duration": 8.5,
        "response": {"model": "m\"1\\", "metadata": {"model": "decoy"}, "service_tier": null,
            "usage": {"input_tokens": 3, "nested": {"list": [1, {"a": "}"}]}}},
        "usage": null
    })
    .to_string();
    let expected = json!({
        "type": "response.completed",
        "duration": 8.5,
        "response": {"model": "m\"1\\", "service_tier": null,
            "usage": {"input_tokens": 3, "nested": {"list": [1, {"a": "}"}]}}},
        "usage": null
    });
    for split in 0..=body.len() {
        let (head, tail) = body.as_bytes().split_at(split);
        assert_eq!(
            values(&[head, tail]),
            std::slice::from_ref(&expected),
            "split at {split}"
        );
    }
}

#[test]
fn reads_every_element_of_a_chunk_array_and_an_unfinished_document() {
    let found = scan(&[br#"[{"usage":{"a":1}}, {"usage":{"a":2}},{"usage":{"a":3},"x":["#]);
    assert!(found[0].in_chunk_array);
    let found: Vec<_> = found.into_iter().map(Document::into_value).collect();
    assert_eq!(
        found,
        [
            json!({"usage": {"a": 1}}),
            json!({"usage": {"a": 2}}),
            json!({"usage": {"a": 3}})
        ]
    );
}

#[test]
fn drops_an_oversized_field_and_tolerates_garbage() {
    let huge = format!(
        r#"{{"model":"{}","usage":{{"a":1}}}}"#,
        "m".repeat(MAX_FIELD_BYTES)
    );
    assert_eq!(values(&[huge.as_bytes()]), [json!({"usage": {"a": 1}})]);
    for garbage in [
        &b"}}]]{{\"\\"[..],
        b"[DONE]",
        b"\x00\xff\"",
        b"{\"usage\":{",
        b",:,",
    ] {
        let _ = values(&[garbage]);
    }
    let deep = "[".repeat(MAX_DEPTH * 4);
    let mut scanner = JsonScanner::default();
    scanner.feed(deep.as_bytes(), &mut |_| {});
    assert!(scanner.abandoned && scanner.stack.len() <= MAX_DEPTH);
}

#[test]
fn tells_output_from_bookkeeping() {
    let has_output = |body: &str| scan(&[body.as_bytes()]).iter().any(Document::has_output);
    assert!(!has_output(
        r#"{"choices":[{"delta":{"role":"assistant","content":""}}]}"#
    ));
    assert!(has_output(r#"{"choices":[{"delta":{"content":"\n"}}]}"#));
    assert!(has_output(
        r#"{"candidates":[{"content":{"parts":[{"text":"a"}]}}]}"#
    ));
    assert!(!has_output(
        r#"{"type":"response.created","response":{"instructions":"x","text":"y"}}"#
    ));
    assert!(has_output(
        r#"{"type":"response.output_text.delta","delta":"a"}"#
    ));
    assert!(has_output(
        r#"{"type":"content_block_delta","delta":{"text":"a"}}"#
    ));
}

#[test]
fn counts_finished_images() {
    let count = |body: &str, urls| -> u64 {
        scan(&[body.as_bytes()])
            .iter()
            .map(|d| d.image_count(urls))
            .sum()
    };
    assert_eq!(
        count(r#"{"data":[{"b64_json":"AA"},{"b64_json":null}]}"#, true),
        1
    );
    assert_eq!(
        count(
            r#"{"data":[{"url":"https://a"},{"url":"https://b"}]}"#,
            true
        ),
        2
    );
    assert_eq!(count(r#"{"data":[{"url":"https://a"}]}"#, false), 0);
    assert_eq!(
        count(
            r#"{"type":"image_generation.partial_image","b64_json":"AA"}"#,
            true
        ),
        0
    );
}
