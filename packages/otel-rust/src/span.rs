//! The span model and its OTLP/HTTP JSON encoding.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use uuid::Uuid;

/// `SPAN_KIND_SERVER`.
const KIND_SERVER: u8 = 2;
/// `STATUS_CODE_ERROR`.
const STATUS_ERROR: u8 = 2;

/// The caller's side of a W3C `traceparent` header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RemoteParent {
    pub(crate) trace_id: u128,
    pub(crate) span_id: u64,
    pub(crate) sampled: bool,
}

impl RemoteParent {
    pub(crate) fn parse(header: &str) -> Option<Self> {
        let mut parts = header.trim().split('-');
        let version = hex_field(parts.next()?, 2)?;
        let trace_id = hex_field(parts.next()?, 32)?;
        let span_id = u64::try_from(hex_field(parts.next()?, 16)?).ok()?;
        let flags = hex_field(parts.next()?, 2)?;
        // Version 00 has exactly four fields; a later one may add more.
        let malformed = version == 0xff || (version == 0 && parts.next().is_some());
        if malformed || trace_id == 0 || span_id == 0 {
            return None;
        }
        Some(Self {
            trace_id,
            span_id,
            sampled: flags & 1 == 1,
        })
    }
}

fn hex_field(field: &str, len: usize) -> Option<u128> {
    let valid = field.len() == len && field.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !valid {
        return None;
    }
    u128::from_str_radix(field, 16).ok()
}

pub(crate) fn random_trace_id() -> u128 {
    Uuid::new_v4().as_u128()
}

#[derive(Debug)]
pub(crate) struct RequestSpan {
    pub(crate) trace_id: u128,
    pub(crate) parent_span_id: Option<u64>,
    pub(crate) method: &'static str,
    pub(crate) route: Option<String>,
    pub(crate) status: u16,
    pub(crate) start: SystemTime,
    pub(crate) duration: Duration,
}

impl RequestSpan {
    fn encode(&self) -> Value {
        // The low half holds random bits only; the high half has the version.
        let (_, span_id) = Uuid::new_v4().as_u64_pair();
        let start = self.start.duration_since(UNIX_EPOCH).unwrap_or_default();
        let name = self.route.as_ref().map_or_else(
            || self.method.to_owned(),
            |route| format!("{} {route}", self.method),
        );
        let mut attributes = vec![
            string_attribute("http.request.method", self.method),
            json!({
                "key": "http.response.status_code",
                "value": { "intValue": self.status.to_string() },
            }),
        ];
        if let Some(route) = &self.route {
            attributes.push(string_attribute("http.route", route));
        }
        let mut span = json!({
            "traceId": format!("{:032x}", self.trace_id),
            "spanId": format!("{span_id:016x}"),
            "name": name,
            "kind": KIND_SERVER,
            "startTimeUnixNano": start.as_nanos().to_string(),
            "endTimeUnixNano": (start + self.duration).as_nanos().to_string(),
            "attributes": attributes,
            "status": {},
        });
        if let Some(parent) = self.parent_span_id {
            span["parentSpanId"] = json!(format!("{parent:016x}"));
        }
        if self.status >= 500 {
            span["status"] = json!({ "code": STATUS_ERROR });
        }
        span
    }
}

fn string_attribute(key: &str, value: &str) -> Value {
    json!({ "key": key, "value": { "stringValue": value } })
}

/// An OTLP `ExportTraceServiceRequest`.
pub(crate) fn encode_batch(service_name: &str, spans: &[RequestSpan]) -> String {
    json!({
        "resourceSpans": [{
            "resource": {
                "attributes": [string_attribute("service.name", service_name)],
            },
            "scopeSpans": [{
                "scope": {
                    "name": env!("CARGO_PKG_NAME"),
                    "version": env!("CARGO_PKG_VERSION"),
                },
                "spans": spans.iter().map(RequestSpan::encode).collect::<Vec<_>>(),
            }],
        }],
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::RemoteParent;

    const TRACE: &str = "0af7651916cd43dd8448eb211c80319c";
    const SPAN: &str = "b7ad6b7169203331";

    #[test]
    fn parses_only_valid_traceparents() {
        let parent = |sampled| {
            Some(RemoteParent {
                trace_id: 0x0af7_6519_16cd_43dd_8448_eb21_1c80_319c,
                span_id: 0xb7ad_6b71_6920_3331,
                sampled,
            })
        };
        for (header, expected) in [
            (format!("00-{TRACE}-{SPAN}-01"), parent(true)),
            (format!("00-{TRACE}-{SPAN}-00"), parent(false)),
            (format!("01-{TRACE}-{SPAN}-01-later"), parent(true)),
            (format!("00-{TRACE}-{SPAN}-01-extra"), None),
            (format!("ff-{TRACE}-{SPAN}-01"), None),
            (format!("00-{}-{SPAN}-01", "0".repeat(32)), None),
            (format!("00-{TRACE}-{}-01", "0".repeat(16)), None),
            (format!("00-{TRACE}-{SPAN}"), None),
            (format!("00-+{}-{SPAN}-01", &TRACE[1..]), None),
            (String::new(), None),
        ] {
            assert_eq!(RemoteParent::parse(&header), expected, "{header}");
        }
    }
}
