//! The headers of intercepted requests, as they are passed on.

use hyper::header::{self, HeaderMap};

pub(super) fn copy_filtered_request_headers(
    src: &HeaderMap,
    dst: &mut HeaderMap,
    is_h2: bool,
    bare_host: &str,
    port: u16,
) {
    let mut has_host = false;
    let mut client_accepts_gzip = false;
    for (name, val) in src {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "proxy-connection" || lower == "proxy-authorization" {
            continue;
        }
        if lower == "accept-encoding" {
            if val
                .to_str()
                .ok()
                .is_some_and(|v| v.to_ascii_lowercase().contains("gzip"))
            {
                client_accepts_gzip = true;
            }
            continue;
        }
        if is_h2 {
            if lower == "te" {
                let is_trailers = val
                    .to_str()
                    .ok()
                    .is_some_and(|v| v.trim().eq_ignore_ascii_case("trailers"));
                if !is_trailers {
                    continue;
                }
            } else if matches!(
                lower.as_str(),
                "connection" | "keep-alive" | "transfer-encoding" | "trailer" | "upgrade" | "host"
            ) {
                continue;
            }
        }
        if lower == "host" {
            has_host = true;
        }
        dst.append(name.clone(), val.clone());
    }
    if client_accepts_gzip {
        dst.insert(
            header::ACCEPT_ENCODING,
            http::HeaderValue::from_static("gzip"),
        );
    }
    if !is_h2
        && !has_host
        && let Ok(host_val) = if port == 443 {
            http::HeaderValue::from_str(bare_host)
        } else {
            http::HeaderValue::from_str(&format!("{bare_host}:{port}"))
        }
    {
        dst.insert(header::HOST, host_val);
    }
}
