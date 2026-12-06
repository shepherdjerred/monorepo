//! Each authenticated request uses a TLS client tied to one paired host.

use std::{sync::Arc, time::Duration};

use reqwest::{blocking::Client, redirect::Policy};
use rustls::{
    CertificateError, ClientConfig, DigitallySignedStruct, Error, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{WebPkiSupportedAlgorithms, ring, verify_tls12_signature, verify_tls13_signature},
    pki_types::{CertificateDer, ServerName, UnixTime},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use url::Url;

pub(crate) type Result<T> = std::result::Result<T, String>;

pub(crate) enum CommandFailure {
    Rejected(String),
    Unconfirmed(String),
}

/// Only the address and pin may be saved outside the operating system's credential store.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Address {
    pub url: String,
    pub certificate_sha256: String,
}

impl Address {
    pub(crate) fn new(endpoint: &str, fingerprint: &str) -> Result<Self> {
        let mut url = Url::parse(endpoint.trim())
            .map_err(|_| "Enter a complete HTTPS address.".to_string())?;
        if url.scheme() != "https"
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err("Enter the host's HTTPS address and port.".into());
        }
        url.set_path("");
        let pin = fingerprint.trim().replace(':', "").to_ascii_lowercase();
        parse_pin(&pin)?;
        Ok(Self {
            url: url.as_str().trim_end_matches('/').to_owned(),
            certificate_sha256: pin,
        })
    }
}

fn parse_pin(pin: &str) -> Result<[u8; 32]> {
    let mut digest = [0; 32];
    hex::decode_to_slice(pin, &mut digest)
        .map_err(|_| "Enter the host's 64-digit SHA-256 certificate fingerprint.".to_string())?;
    Ok(digest)
}

#[derive(Debug)]
struct PinnedCertificate {
    digest: [u8; 32],
    algorithms: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for PinnedCertificate {
    fn verify_server_cert(
        &self,
        leaf: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<ServerCertVerified, Error> {
        if Sha256::digest(leaf.as_ref()).as_slice() == self.digest {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(Error::InvalidCertificate(
                CertificateError::ApplicationVerificationFailure,
            ))
        }
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(message, cert, dss, &self.algorithms)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(message, cert, dss, &self.algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algorithms.supported_schemes()
    }
}

#[derive(Clone)]
pub(crate) struct Api {
    base: Url,
    client: Client,
    token: String,
}

/// Build a TLS client that accepts only the explicitly paired host certificate.
pub fn pinned_tls(fingerprint: &str) -> std::result::Result<ClientConfig, String> {
    let provider = Arc::new(ring::default_provider());
    let verifier = PinnedCertificate {
        digest: parse_pin(fingerprint)?,
        algorithms: provider.signature_verification_algorithms,
    };
    Ok(ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth())
}

impl Api {
    pub(crate) fn new(address: &Address, token: String) -> Result<Self> {
        let address = Address::new(&address.url, &address.certificate_sha256)?;
        let config = pinned_tls(&address.certificate_sha256)?;
        let client = Client::builder()
            .tls_backend_preconfigured(config)
            .https_only(true)
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            base: Url::parse(&address.url).map_err(|e| e.to_string())?,
            client,
            token,
        })
    }
    pub(crate) fn authenticate(&mut self, token: String) {
        self.token = token;
    }
    fn endpoint(&self, parts: &[&str]) -> Url {
        let mut url = self.base.clone();
        // Address::new requires an HTTPS origin, which always accepts segments.
        if let Ok(mut segments) = url.path_segments_mut() {
            segments.clear().push("v1").extend(parts.iter().copied());
        }
        url
    }
    fn send(
        &self,
        request: reqwest::blocking::RequestBuilder,
    ) -> Result<reqwest::blocking::Response> {
        let request = if self.token.is_empty() {
            request
        } else {
            request.bearer_auth(&self.token)
        };
        request.send().map_err(|e| {
            if e.is_connect() { "Could not connect securely. Check the host address, certificate fingerprint, and network.".to_owned() }
            else if e.is_timeout() { "Host timed out. Check the connection.".to_owned() }
            else { format!("Host request failed: {e}") }
        })
    }
    fn check(response: reqwest::blocking::Response) -> Result<reqwest::blocking::Response> {
        if !response.status().is_success() {
            let status = response.status();
            let problem = response.json::<serde_json::Value>().ok().and_then(|v| {
                v.get("error")
                    .or_else(|| v.get("message"))
                    .and_then(|v| v.as_str())
                    .map(str::to_owned)
            });
            return Err(problem.map_or_else(
                || format!("Host returned {status}."),
                |p| format!("{status}: {p}"),
            ));
        }
        Ok(response)
    }
    fn response(
        &self,
        request: reqwest::blocking::RequestBuilder,
    ) -> Result<reqwest::blocking::Response> {
        Self::check(self.send(request)?)
    }
    fn finish<T: DeserializeOwned>(&self, request: reqwest::blocking::RequestBuilder) -> Result<T> {
        self.response(request)?
            .json()
            .map_err(|e| format!("Unexpected host response: {e}"))
    }
    pub(crate) fn get<T: DeserializeOwned>(&self, path: &[&str]) -> Result<T> {
        self.finish(self.client.get(self.endpoint(path)))
    }
    pub(crate) fn usage(
        &self,
        provider_id: &str,
        force: bool,
    ) -> Result<agent_chat_protocol::ProviderUsage> {
        let mut url = self.endpoint(&["usage", provider_id]);
        if force {
            url.query_pairs_mut().append_pair("refresh", "true");
        }
        // Allow the host's bounded (15 s) provider read to return its stale or unavailable status.
        let response = self.send(self.client.get(url).timeout(Duration::from_secs(22)))?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err("This host does not expose usage for this provider.".into());
        }
        let usage: agent_chat_protocol::ProviderUsage = Self::check(response)?
            .json()
            .map_err(|e| format!("Unexpected usage response: {e}"))?;
        if usage.provider_id != provider_id {
            return Err("The host returned usage for a different provider.".into());
        }
        Ok(usage)
    }
    pub(crate) fn get_optional<T: DeserializeOwned>(&self, path: &[&str]) -> Result<Option<T>> {
        let response = self.send(self.client.get(self.endpoint(path)))?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Self::check(response)?
            .json()
            .map(Some)
            .map_err(|e| format!("Unexpected host response: {e}"))
    }
    pub(crate) fn events(
        &self,
        chat: &str,
        after: u64,
        usage_revision: u64,
    ) -> Result<(Vec<agent_chat_protocol::RecordedEvent>, Option<u64>)> {
        self.events_with_wait(chat, after, usage_revision, 15_000)
    }

    pub(crate) fn events_with_wait(
        &self,
        chat: &str,
        after: u64,
        usage_revision: u64,
        wait_ms: u64,
    ) -> Result<(Vec<agent_chat_protocol::RecordedEvent>, Option<u64>)> {
        let mut url = self.endpoint(&["chats", chat, "events"]);
        url.query_pairs_mut()
            .append_pair("after", &after.to_string())
            .append_pair("usage_revision", &usage_revision.to_string())
            .append_pair("wait_ms", &wait_ms.to_string());
        let response = self.response(self.client.get(url).timeout(Duration::from_secs(22)))?;
        let revision = response
            .headers()
            .get(agent_chat_protocol::USAGE_REVISION_HEADER)
            .map(|v| {
                v.to_str()
                    .ok()
                    .and_then(|n| n.parse().ok())
                    .ok_or("Invalid host usage revision")
            })
            .transpose()?;
        let events = response
            .json()
            .map_err(|e| format!("Unexpected host response: {e}"))?;
        Ok((events, revision))
    }
    pub(crate) fn files(&self, chat: &str, prefix: &str) -> Result<Vec<String>> {
        let mut url = self.endpoint(&["chats", chat, "files"]);
        url.query_pairs_mut().append_pair("prefix", prefix);
        self.finish(self.client.get(url))
    }
    pub(crate) fn history(
        &self,
        query: &crate::HistoryQuery,
        before: Option<&agent_chat_protocol::HistoryEntry>,
    ) -> Result<Vec<agent_chat_protocol::HistoryEntry>> {
        let mut url = self.endpoint(&["history"]);
        {
            let mut pairs = url.query_pairs_mut();
            pairs
                .append_pair("q", &query.query)
                .append_pair("archived", if query.archived { "true" } else { "false" })
                .append_pair("limit", "101");
            for (name, value) in [("pinned", query.pinned), ("unread", query.unread)] {
                if let Some(value) = value {
                    pairs.append_pair(name, if value { "true" } else { "false" });
                }
            }
            for (name, value) in [
                ("project_id", &query.project_id),
                ("provider_id", &query.provider_id),
                ("status", &query.status),
            ] {
                if let Some(value) = value {
                    pairs.append_pair(name, value);
                }
            }
            if let Some(entry) = before {
                pairs
                    .append_pair("before_id", &entry.chat.id.0)
                    .append_pair("before_updated", &entry.updated_at.to_string())
                    .append_pair("before_pinned", if entry.pinned { "true" } else { "false" });
            }
        }
        self.finish(self.client.get(url)).map_err(|error| if error.contains("404 Not Found") { "This host is running an older Agent Chat. Restart it with the host bundled with this app.".to_string() } else {error})
    }
    pub(crate) fn download(
        &self,
        chat: &str,
        file: &agent_chat_protocol::AttachmentRef,
    ) -> Result<Vec<u8>> {
        use std::io::Read;
        if file.size > agent_chat_protocol::MAX_ATTACHMENT_BYTES as u64 {
            return Err("Attachment exceeds the preview limit.".into());
        }
        let response = self.response(self.client.get(self.endpoint(&[
            "chats",
            chat,
            "attachments",
            &file.id,
        ])))?;
        let mut bytes = Vec::new();
        response
            .take(file.size + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Could not download attachment: {e}"))?;
        if bytes.len() as u64 != file.size {
            return Err("The downloaded file size differs from the saved attachment.".into());
        }
        Ok(bytes)
    }
    pub(crate) fn upload(
        &self,
        chat: &str,
        name: &str,
        mime: &str,
        bytes: Vec<u8>,
    ) -> Result<agent_chat_protocol::AttachmentRef> {
        let mut url = self.endpoint(&["chats", chat, "attachments"]);
        url.query_pairs_mut()
            .append_pair("name", name)
            .append_pair("mime", mime);
        self.finish(
            self.client
                .post(url)
                .header(reqwest::header::CONTENT_TYPE, mime)
                .body(bytes),
        )
    }
    pub(crate) fn change(
        &self,
        method: reqwest::Method,
        path: &[&str],
        body: &impl Serialize,
    ) -> Result<()> {
        self.response(self.client.request(method, self.endpoint(path)).json(body))?;
        Ok(())
    }
    pub(crate) fn post<T: DeserializeOwned>(
        &self,
        path: &[&str],
        body: &impl Serialize,
    ) -> Result<T> {
        self.finish(self.client.post(self.endpoint(path)).json(body))
    }

    pub(crate) fn command(
        &self,
        chat: &agent_chat_protocol::ChatId,
        command: &agent_chat_protocol::ChatCommand,
    ) -> std::result::Result<agent_chat_protocol::CommandReceipt, CommandFailure> {
        self.confirmed_post(&["chats", &chat.0, "commands"], command)
    }

    pub(crate) fn confirmed_post<T: DeserializeOwned>(
        &self,
        path: &[&str],
        body: &impl Serialize,
    ) -> std::result::Result<T, CommandFailure> {
        let response = self
            .send(self.client.post(self.endpoint(path)).json(body))
            .map_err(CommandFailure::Unconfirmed)?;
        let rejected = matches!(
            response.status(),
            reqwest::StatusCode::BAD_REQUEST
                | reqwest::StatusCode::UNAUTHORIZED
                | reqwest::StatusCode::NOT_FOUND
                | reqwest::StatusCode::CONFLICT
        );
        Self::check(response)
            .map_err(|error| {
                if rejected {
                    CommandFailure::Rejected(error)
                } else {
                    CommandFailure::Unconfirmed(error)
                }
            })?
            .json()
            .map_err(|error| {
                CommandFailure::Unconfirmed(format!("Unexpected host response: {error}"))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handshake_authenticates_only_the_paired_leaf() {
        let paired = CertificateDer::from(b"certificate A".to_vec());
        let changed = CertificateDer::from(b"certificate B".to_vec());
        let verifier = PinnedCertificate {
            digest: Sha256::digest(paired.as_ref()).into(),
            algorithms: ring::default_provider().signature_verification_algorithms,
        };
        let name = ServerName::try_from("macbook.local").expect("valid name");
        let verify = |leaf| verifier.verify_server_cert(leaf, &[], &name, &[], UnixTime::now());
        assert!(verify(&paired).is_ok());
        assert!(matches!(
            verify(&changed),
            Err(Error::InvalidCertificate(
                CertificateError::ApplicationVerificationFailure
            ))
        ));
    }
    #[test]
    fn accepts_only_a_pinned_https_origin() {
        let pin = "1A:".repeat(31) + "1A";
        let a = Address::new("https://[::1]:9154/", &pin).expect("valid pinned host");
        assert_eq!(a.certificate_sha256, "1a".repeat(32));
        for url in [
            "http://a:123",
            "https://joe@host",
            "https://host/path",
            "https://host/?a=1",
            "file:///foo",
        ] {
            assert!(Address::new(url, &pin).is_err(), "{url}");
        }
        assert!(Address::new("https://a:42", "xyz").is_err());
    }
}
