use super::recording::{WsSession, record_ws_turn};
use super::ws_turn::{ServerSignal, WsTurn};
use super::{
    InterceptContext, ProxyResponse, connect_upstream_tls, error_response, header_map_to_hashmap,
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use futures_util::{SinkExt, StreamExt};
use http::{Method, Request, Response, StatusCode, Version, header};
use http_body_util::{BodyExt, Empty};
use hyper::body::Incoming;
use hyper_util::rt::TokioIo;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::Role;

pub(super) fn is_websocket_upgrade(req: &Request<Incoming>) -> bool {
    if req.method() != Method::GET {
        return false;
    }
    let has_conn_upgrade = req
        .headers()
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|v| {
            v.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("upgrade"))
        });
    let has_ws_upgrade = req
        .headers()
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("websocket"));
    has_conn_upgrade && has_ws_upgrade
}

pub(super) async fn handle_websocket_upgrade(
    mut req: Request<Incoming>,
    ctx: Arc<InterceptContext>,
) -> ProxyResponse {
    let started_at = Utc::now();
    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    let handshake_headers = header_map_to_hashmap(req.headers());

    let upstream_tls = match connect_upstream_tls(
        &ctx.state,
        &ctx.bare_host,
        ctx.port,
        vec![b"http/1.1".to_vec()],
    )
    .await
    {
        Ok(s) => s,
        Err(err) => return error_response(StatusCode::BAD_GATEWAY, &err.to_string()),
    };

    let (mut sender, conn) =
        match hyper::client::conn::http1::handshake(TokioIo::new(upstream_tls)).await {
            Ok(pair) => pair,
            Err(err) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    &format!("upstream WS handshake failed: {err}"),
                );
            }
        };
    tokio::spawn(async move {
        if let Err(err) = conn.with_upgrades().await {
            tracing::debug!(error = %err, "upstream WS http1 conn ended");
        }
    });

    let mut up_builder = Request::builder()
        .method(req.method().clone())
        .uri(path.as_str())
        .version(Version::HTTP_11);
    for (name, val) in req.headers() {
        // Strip Sec-WebSocket-Extensions so permessage-deflate is not negotiated and text frames stay readable.
        if name
            .as_str()
            .eq_ignore_ascii_case("sec-websocket-extensions")
        {
            continue;
        }
        up_builder = up_builder.header(name, val);
    }
    let up_req = match up_builder.body(Empty::<Bytes>::new()) {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("failed to build upstream WS request: {err}"),
            );
        }
    };

    let mut up_resp = match sender.send_request(up_req).await {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("upstream WS request failed: {err}"),
            );
        }
    };

    if up_resp.status() != StatusCode::SWITCHING_PROTOCOLS {
        let status = up_resp.status();
        let headers = up_resp.headers().clone();
        let body = up_resp.into_body().boxed();
        let mut out = Response::new(body);
        *out.status_mut() = status;
        *out.headers_mut() = headers;
        return out;
    }

    let mut client_resp_builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
    for (name, val) in up_resp.headers() {
        client_resp_builder = client_resp_builder.header(name, val);
    }
    let client_resp = match client_resp_builder.body(
        Empty::<Bytes>::new()
            .map_err(|never| match never {})
            .boxed(),
    ) {
        Ok(r) => r,
        Err(err) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("failed to build 101 response: {err}"),
            );
        }
    };

    let client_upgrade = hyper::upgrade::on(&mut req);
    let upstream_upgrade = hyper::upgrade::on(&mut up_resp);
    let ctx_ws = Arc::clone(&ctx);

    ctx.state.lifecycle.spawn(async move {
        let Ok(client_up) = client_upgrade.await else {
            return;
        };
        let Ok(upstream_up) = upstream_upgrade.await else {
            return;
        };

        let client_ws =
            WebSocketStream::from_raw_socket(TokioIo::new(client_up), Role::Server, None).await;
        let upstream_ws =
            WebSocketStream::from_raw_socket(TokioIo::new(upstream_up), Role::Client, None).await;

        relay_websocket_frames(
            client_ws,
            upstream_ws,
            ctx_ws,
            path,
            handshake_headers,
            started_at,
        )
        .await;
    });

    client_resp
}

async fn relay_websocket_frames<C, U>(
    mut client_ws: WebSocketStream<C>,
    mut upstream_ws: WebSocketStream<U>,
    ctx: Arc<InterceptContext>,
    path: String,
    handshake_headers: HashMap<String, String>,
    started_at: DateTime<Utc>,
) where
    C: AsyncRead + AsyncWrite + Unpin + Send,
    U: AsyncRead + AsyncWrite + Unpin + Send,
{
    let mut turn = WsTurn::new(started_at);
    let session = Arc::new(WsSession {
        state: Arc::clone(&ctx.state),
        caller: ctx.caller_identity.clone(),
        host: ctx.bare_host.clone(),
        path,
        handshake_headers,
    });

    loop {
        tokio::select! {
            // The client connects again, to a process that stays.
            () = ctx.state.lifecycle.closing(), if !turn.in_progress() => {
                let _ = client_ws.close(None).await;
                let _ = upstream_ws.close(None).await;
                break;
            }
            msg_opt = client_ws.next() => {
                let Some(Ok(msg)) = msg_opt else { break };
                if let Message::Text(ref txt) = msg {
                    turn.observe_client(txt.as_str(), Utc::now());
                }
                let is_close = matches!(msg, Message::Close(_));
                if upstream_ws.send(msg).await.is_err() || is_close {
                    break;
                }
            }
            msg_opt = upstream_ws.next() => {
                let Some(Ok(msg)) = msg_opt else { break };
                let received_at = Utc::now();
                let signal = match &msg {
                    Message::Text(txt) => turn
                        .observe_server(txt.as_str(), received_at)
                        .map(|signal| (signal, txt.clone())),
                    _ => None,
                };
                let is_close = matches!(msg, Message::Close(_));
                let send_err = client_ws.send(msg).await.is_err();

                if let Some((signal, text)) = signal {
                    record_ws_turn(&session, &turn, text.as_str(), received_at);
                    if signal == ServerSignal::Completed {
                        turn = WsTurn::new(Utc::now());
                    }
                }

                if send_err || is_close {
                    break;
                }
            }
        }
    }
}
