use crate::attribution::{ProxyCallerIdentity, extract_caller_identity_from_proxy_auth};
use crate::types::GatewayError;
use bytes::Bytes;
use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;

const MAX_CONNECT_HEAD_BYTES: usize = 16 * 1024;

pub(super) struct ConnectRequest {
    pub(super) bare_host: String,
    pub(super) port: u16,
    pub(super) caller_identity: ProxyCallerIdentity,
}

pub(super) struct PrefixedStream {
    pub(super) prefix: Bytes,
    pub(super) cursor: usize,
    pub(super) inner: TcpStream,
}

impl AsyncRead for PrefixedStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.cursor < self.prefix.len() {
            let remaining = &self.prefix[self.cursor..];
            let to_copy = remaining.len().min(buf.remaining());
            buf.put_slice(&remaining[..to_copy]);
            self.cursor += to_copy;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for PrefixedStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

pub(super) async fn read_connect_head(
    stream: &mut TcpStream,
) -> Result<(ConnectRequest, Bytes), GatewayError> {
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0_u8; 1024];

    let header_end = loop {
        if let Some(pos) = find_double_crlf(&buf) {
            break pos;
        }
        if buf.len() >= MAX_CONNECT_HEAD_BYTES {
            return Err(GatewayError::BadRequest(
                "CONNECT request header too large".to_owned(),
            ));
        }
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|err| GatewayError::BadRequest(format!("CONNECT read failed: {err}")))?;
        if n == 0 {
            return Err(GatewayError::BadRequest(
                "EOF before CONNECT headers completed".to_owned(),
            ));
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let head_bytes = &buf[..header_end];
    let leftover = Bytes::copy_from_slice(&buf[header_end..]);
    let head_str = std::str::from_utf8(head_bytes)
        .map_err(|_| GatewayError::BadRequest("non-UTF8 CONNECT header".to_owned()))?;

    let mut lines = head_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| GatewayError::BadRequest("empty CONNECT request".to_owned()))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let authority = parts.next().unwrap_or("");
    let _version = parts.next().unwrap_or("");

    if !method.eq_ignore_ascii_case("CONNECT") || authority.is_empty() {
        return Err(GatewayError::BadRequest(format!(
            "expected CONNECT request, got '{request_line}'"
        )));
    }

    let (bare_host, port) = parse_authority(authority)?;

    let mut gateway_host: Option<String> = None;
    let mut proxy_auth_identity: Option<ProxyCallerIdentity> = None;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((name, val)) = line.split_once(':') {
            let trimmed_name = name.trim();
            let trimmed_val = val.trim();
            if trimmed_name.eq_ignore_ascii_case("x-gateway-host") && !trimmed_val.is_empty() {
                gateway_host = Some(trimmed_val.to_owned());
            } else if trimmed_name.eq_ignore_ascii_case("proxy-authorization")
                && let Some(identity) = extract_caller_identity_from_proxy_auth(trimmed_val)
            {
                proxy_auth_identity = Some(identity);
            }
        }
    }

    let mut caller_identity = proxy_auth_identity.unwrap_or_else(|| ProxyCallerIdentity {
        host: "unknown".to_owned(),
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
    });
    if let Some(gw_host) = gateway_host {
        caller_identity.host = gw_host;
    }

    Ok((
        ConnectRequest {
            bare_host,
            port,
            caller_identity,
        },
        leftover,
    ))
}

fn find_double_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

pub(super) fn parse_authority(authority: &str) -> Result<(String, u16), GatewayError> {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let host = rest[..end].to_ascii_lowercase();
            let after = &rest[end + 1..];
            let port = if let Some(p) = after.strip_prefix(':') {
                p.parse::<u16>()
                    .map_err(|_| GatewayError::BadRequest(format!("invalid port in {authority}")))?
            } else {
                443
            };
            return Ok((host, port));
        }
        return Err(GatewayError::BadRequest(format!(
            "invalid bracketed authority: {authority}"
        )));
    }

    if let Some((h, p)) = trimmed.rsplit_once(':') {
        let port = p
            .parse::<u16>()
            .map_err(|_| GatewayError::BadRequest(format!("invalid port in {authority}")))?;
        Ok((h.to_ascii_lowercase(), port))
    } else {
        Ok((trimmed.to_ascii_lowercase(), 443))
    }
}
