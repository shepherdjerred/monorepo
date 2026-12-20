use super::{BatchProxy, MAX_METADATA_BYTES, MetadataResponse, ProviderVersion};
use crate::types::GatewayError;
use axum::body::Bytes;
use axum::http::{HeaderMap, Method, header};
use bytes::BytesMut;
use futures_util::TryStreamExt;
use std::time::Duration;

impl BatchProxy {
    pub(super) async fn metadata(
        &self,
        method: Method,
        path: &str,
        version: ProviderVersion<'_>,
        body: Bytes,
    ) -> Result<MetadataResponse, GatewayError> {
        let response = self
            .send(method, path, version, body, Some(Duration::from_secs(120)))
            .await?;
        read_metadata(response).await
    }

    pub(super) async fn send(
        &self,
        method: Method,
        path: &str,
        version: ProviderVersion<'_>,
        body: Bytes,
        timeout: Option<Duration>,
    ) -> Result<reqwest::Response, GatewayError> {
        let base = self.config.upstream_urls.anthropic.trim_end_matches('/');
        let mut request = self
            .http
            .request(method, format!("{base}/{path}"))
            .header("x-api-key", self.upstream_key()?)
            .header("anthropic-version", version.version)
            .header(header::ACCEPT_ENCODING, "identity");
        if let Some(beta) = version.beta {
            request = request.header("anthropic-beta", beta);
        }
        if !body.is_empty() {
            request = request
                .header(header::CONTENT_TYPE, "application/json")
                .body(body);
        }
        if let Some(timeout) = timeout {
            request = request.timeout(timeout);
        }
        let response = request.send().await.map_err(upstream_error)?;
        if response
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|value| value != "identity")
        {
            return Err(GatewayError::Upstream(
                "Anthropic batch response unexpectedly encoded".to_owned(),
            ));
        }
        Ok(response)
    }

    pub(super) fn upstream_key(&self) -> Result<&str, GatewayError> {
        self.config
            .upstream_keys
            .anthropic
            .as_deref()
            .filter(|key| !key.trim().is_empty())
            .ok_or_else(|| {
                GatewayError::Config("Anthropic batch upstream is unconfigured".to_owned())
            })
    }
}

pub(super) fn response_headers(response: &reqwest::Response) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for name in ["content-type", "request-id", "retry-after"] {
        if let Some(value) = response.headers().get(name) {
            headers.insert(name, value.clone());
        }
    }
    headers
}

pub(super) async fn read_metadata(
    response: reqwest::Response,
) -> Result<MetadataResponse, GatewayError> {
    let status = response.status();
    let headers = response_headers(&response);
    let mut stream = response.bytes_stream();
    let mut body = BytesMut::new();
    while let Some(chunk) = stream.try_next().await.map_err(upstream_error)? {
        if chunk.len() > MAX_METADATA_BYTES.saturating_sub(body.len()) {
            return Err(GatewayError::Upstream(
                "Anthropic batch metadata exceeds size limit".to_owned(),
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(MetadataResponse {
        status,
        headers,
        body: body.freeze(),
    })
}

pub(super) fn upstream_error(error: reqwest::Error) -> GatewayError {
    GatewayError::Upstream(format!(
        "Anthropic batch HTTP request failed: {}",
        error.without_url()
    ))
}
