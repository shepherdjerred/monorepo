use super::{BodyScanner, Document};
use serde_json::{Map, Value};

/// Kinds of event kept. Providers use fewer than five that carry usage.
const MAX_KINDS: usize = 8;

/// The accounting fields of a body, with the latest value of each for every kind of event.
#[derive(Debug, Default)]
pub(crate) struct AccountingFields(Vec<Map<String, Value>>);

impl AccountingFields {
    /// Marked as an extract of the body.
    pub(crate) fn keep(&mut self, document: Document) {
        let Value::Object(mut fields) = document.into_value() else {
            return;
        };
        if fields.keys().all(|key| key == "type") {
            return;
        }
        fields.insert("truncated".to_owned(), Value::Bool(true));
        let kind = fields.get("type");
        if let Some(known) = self.0.iter_mut().find(|event| event.get("type") == kind) {
            known.extend(fields);
            return;
        }
        if self.0.len() == MAX_KINDS {
            // Usage usually comes last.
            self.0.remove(0);
        }
        self.0.push(fields);
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// One JSON object, for a body that was not a stream.
    pub(crate) fn into_document(self) -> Vec<u8> {
        let fields = self.0.into_iter().flatten().collect();
        Value::Object(fields).to_string().into_bytes()
    }

    /// Server-Sent Events that can follow a stream cut at any byte.
    pub(crate) fn into_events(self) -> Vec<u8> {
        let mut events = Vec::new();
        for event in self.0 {
            // The blank line also ends an event that was cut in two.
            events.extend_from_slice(b"\n\ndata: ");
            events.extend_from_slice(Value::Object(event).to_string().as_bytes());
        }
        events.extend_from_slice(b"\n\n");
        events
    }

    #[cfg(test)]
    pub(crate) fn heap_bytes(&self) -> usize {
        self.0.iter().map(super::map_heap_bytes).sum()
    }
}

/// `body` reduced to its accounting fields, for one too large to parse.
pub(crate) fn accounting_body(content_type: &str, body: &[u8]) -> Vec<u8> {
    let mut scanner = BodyScanner::new(content_type);
    let mut fields = AccountingFields::default();
    scanner.feed(body, &mut |document, _| fields.keep(document));
    scanner.finish(&mut |document, _| fields.keep(document));
    if scanner.is_stream() {
        fields.into_events()
    } else {
        fields.into_document()
    }
}
