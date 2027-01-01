use super::capture::{BodyCapture, Captured, TeeBody};
use super::headers::copy_filtered_request_headers;
use super::recording::{finish_request, record};
use super::{
    InterceptContext, ProxyResponse, connect_upstream_tls, error_response, header_map_to_hashmap,
};
use crate::parsers::{HttpExchange, parse_http_exchange, reads_bodies};
use chrono::Utc;
use http::{HeaderMap, Request, Response, StatusCode, Version};
use http_body_util::BodyExt;
use hyper::body::Incoming;
use hyper_util::rt::{TokioExecutor, TokioIo};
use std::collections::HashMap;
use std::sync::Arc;

pub(super) async fn handle_http_request(
    req: Request<Incoming>,
    ctx: Arc<InterceptContext>,
) -> ProxyResponse {
    let started_at = Utc::now();
    let method_str = req.method().as_str().to_owned();
    let path = req
        .uri()
        .path_and_query()
        .map_or_else(|| "/".to_owned(), |pq| pq.as_str().to_owned());
    let req_headers_map = header_map_to_hashmap(req.headers());

    let alpn = match ctx.client_alpn.as_deref() {
        Some(b"h2") => vec![b"h2".to_vec(), b"http/1.1".to_vec()],
        _ => vec![b"http/1.1".to_vec()],
    };

    let upstream_tls = match connect_upstream_tls(&ctx.state, &ctx.bare_host, ctx.port, alpn).await
    {
        Ok(s) => s,
        Err(err) => return error_response(StatusCode::BAD_GATEWAY, &err.to_string()),
    };

    let negotiated_h2 = upstream_tls.get_ref().1.alpn_protocol() == Some(b"h2");

    let (parts, req_incoming) = req.into_parts();
    let capture = |headers: &HashMap<String, String>| {
        if reads_bodies(&ctx.bare_host) {
            let state = &ctx.state;
            BodyCapture::new(headers, state.max_capture_bytes, &state.recording.captured)
        } else {
            BodyCapture::off()
        }
    };
    let req_capture = capture(&req_headers_map);
    let req_tee = TeeBody::new(req_incoming, Arc::clone(&req_capture), None);

    let target_uri_str = if negotiated_h2 {
        let authority = if ctx.port == 443 {
            if ctx.bare_host.contains(':') {
                format!("[{}]", ctx.bare_host)
            } else {
                ctx.bare_host.clone()
            }
        } else if ctx.bare_host.contains(':') {
            format!("[{}]:{}", ctx.bare_host, ctx.port)
        } else {
            format!("{}:{}", ctx.bare_host, ctx.port)
        };
        let normalized_path = if path.starts_with('/') {
            path.clone()
        } else {
            format!("/{path}")
        };
        format!("https://{authority}{normalized_path}")
    } else {
        path.clone()
    };
    let target_uri: http::Uri = match target_uri_str.parse() {
        Ok(u) => u,
        Err(err) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                &format!("invalid request URI '{target_uri_str}': {err}"),
            );
        }
    };

    let mut out_req = Request::new(req_tee);
    *out_req.method_mut() = parts.method;
    *out_req.uri_mut() = target_uri;
    *out_req.version_mut() = if negotiated_h2 {
        Version::HTTP_2
    } else {
        Version::HTTP_11
    };

    copy_filtered_request_headers(
        &parts.headers,
        out_req.headers_mut(),
        negotiated_h2,
        &ctx.bare_host,
        ctx.port,
    );

    let upstream_resp = if negotiated_h2 {
        match hyper::client::conn::http2::handshake(
            TokioExecutor::new(),
            TokioIo::new(upstream_tls),
        )
        .await
        {
            Ok((mut sender, conn)) => {
                tokio::spawn(async move {
                    if let Err(err) = conn.await {
                        tracing::debug!(error = %err, "upstream h2 conn ended");
                    }
                });
                sender.send_request(out_req).await
            }
            Err(err) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream h2 handshake failed: {err}"),
                );
            }
        }
    } else {
        match hyper::client::conn::http1::handshake(TokioIo::new(upstream_tls)).await {
            Ok((mut sender, conn)) => {
                tokio::spawn(async move {
                    if let Err(err) = conn.await {
                        tracing::debug!(error = %err, "upstream h1 conn ended");
                    }
                });
                sender.send_request(out_req).await
            }
            Err(err) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream h1 handshake failed: {err}"),
                );
            }
        }
    };

    let resp = match upstream_resp {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("upstream request failed: {err}"),
            );
        }
    };

    let status = resp.status();
    let resp_headers = resp.headers().clone();
    let resp_headers_map = header_map_to_hashmap(&resp_headers);

    let resp_capture = capture(&resp_headers_map);
    let client_h2 = ctx.client_alpn.as_deref() == Some(b"h2");

    let on_complete = Box::new(move |response: Captured| {
        let ended_at = Utc::now();
        let request = finish_request(&ctx.state, &req_capture, &response);

        let lifecycle = ctx.state.lifecycle.clone();
        lifecycle.spawn(async move {
            let parsing = Arc::clone(&ctx);
            let parse = move || {
                let mut parsed = parse_http_exchange(&HttpExchange {
                    host: &parsing.bare_host,
                    method: &method_str,
                    path: &path,
                    status_code: status.as_u16(),
                    request_headers: &req_headers_map,
                    response_headers: &resp_headers_map,
                    request_body: &request.bytes,
                    response_body: &response.bytes,
                    caller_host: &parsing.caller_identity.host,
                    started_at,
                    ended_at,
                });
                response.set_ttft(&mut parsed, started_at);
                parsed
            };
            record(&ctx.state, &ctx.caller_identity, parse).await;
        });
    });

    let resp_tee = TeeBody::new(resp.into_body(), resp_capture, Some(on_complete));

    let mut client_resp = Response::new(resp_tee.boxed());
    *client_resp.status_mut() = status;
    copy_filtered_response_headers(&resp_headers, client_resp.headers_mut(), client_h2);
    client_resp
}

fn copy_filtered_response_headers(src: &HeaderMap, dst: &mut HeaderMap, client_h2: bool) {
    for (name, val) in src {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection" | "keep-alive" | "transfer-encoding" | "proxy-connection"
        ) {
            continue;
        }
        if client_h2 && lower == "upgrade" {
            continue;
        }
        dst.append(name.clone(), val.clone());
    }
}
