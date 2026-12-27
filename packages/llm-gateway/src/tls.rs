use crate::types::GatewayError;
use rcgen::{
    BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, GeneralSubtree, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, NameConstraints,
};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use std::collections::HashMap;
use std::fs;
use std::io::BufReader;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::RwLock;

mod name_constraints;

/// Upstream hostnames whose TLS traffic is intercepted for subscription CLI observability.
pub const INTERCEPTED_HOSTS: [&str; 6] = [
    "api.anthropic.com",
    "chatgpt.com",
    "daily-cloudcode-pa.googleapis.com",
    "cli-chat-proxy.grok.com",
    "api.meta.ai",
    "api2.cursor.sh",
];

/// Strip an optional `:port` suffix from a host or `CONNECT` authority, handling bracketed IPv6.
#[must_use]
pub fn strip_port(host: &str) -> &str {
    let trimmed = host.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            return &rest[..end];
        }
        return trimmed;
    }
    trimmed.split(':').next().unwrap_or(trimmed)
}

/// Returns `true` if `host` (ignoring optional `:port` and ASCII case) is intercepted by MITM.
#[must_use]
pub fn is_intercepted_host(host: &str) -> bool {
    let bare = strip_port(host).to_ascii_lowercase();
    INTERCEPTED_HOSTS.iter().any(|h| *h == bare)
}

/// Certificate authority that dynamically signs leaf TLS certificates for intercepted hosts.
pub struct CertAuthority {
    issuer: Issuer<'static, KeyPair>,
    ca_cert_der: CertificateDer<'static>,
    ca_cert_pem: String,
    name_constraints: Option<NameConstraints>,
    cache: RwLock<HashMap<String, Arc<rustls::ServerConfig>>>,
}

impl std::fmt::Debug for CertAuthority {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CertAuthority")
            .field("ca_cert_pem_len", &self.ca_cert_pem.len())
            .finish()
    }
}

impl CertAuthority {
    /// Load an existing CA certificate and private key from PEM files on disk.
    pub fn from_pem_files(cert_path: &Path, key_path: &Path) -> Result<Self, GatewayError> {
        let cert_pem = fs::read_to_string(cert_path).map_err(|err| {
            GatewayError::Tls(format!(
                "failed to read CA cert {}: {err}",
                cert_path.display()
            ))
        })?;
        let key_pem = fs::read_to_string(key_path).map_err(|err| {
            GatewayError::Tls(format!(
                "failed to read CA key {}: {err}",
                key_path.display()
            ))
        })?;
        Self::from_pem_strs(&cert_pem, &key_pem)
    }

    /// Load an existing CA certificate and private key from PEM-encoded strings.
    pub fn from_pem_strs(cert_pem: &str, key_pem: &str) -> Result<Self, GatewayError> {
        let mut reader = BufReader::new(cert_pem.as_bytes());
        let ca_cert_der = rustls_pemfile::certs(&mut reader)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| GatewayError::Tls(format!("failed to parse CA cert PEM: {err}")))?
            .into_iter()
            .next()
            .ok_or_else(|| GatewayError::Tls("CA cert PEM contained no certificates".to_owned()))?;

        let ca_key = KeyPair::from_pem(key_pem)
            .map_err(|err| GatewayError::Tls(format!("failed to parse CA key PEM: {err}")))?;
        // Takes the subject and key identifier from the certificate as it is, so clients
        // that trust this CA keep verifying the leaves.
        let issuer = Issuer::from_ca_cert_der(&ca_cert_der, ca_key).map_err(|err| {
            GatewayError::Tls(format!("failed to parse CA cert parameters: {err}"))
        })?;

        Ok(Self {
            issuer,
            name_constraints: name_constraints::read(&ca_cert_der)?,
            ca_cert_der,
            ca_cert_pem: cert_pem.to_owned(),
            cache: RwLock::new(HashMap::new()),
        })
    }

    /// Generate an ephemeral name-constrained CA for tests and dev bootstrap.
    ///
    /// Returns `(ca_cert_pem, ca_key_pem, CertAuthority)`.
    pub fn generate_ephemeral_ca(
        allowed_hosts: &[&str],
    ) -> Result<(String, String, Self), GatewayError> {
        let ca_key = KeyPair::generate()
            .map_err(|err| GatewayError::Tls(format!("failed to generate CA keypair: {err}")))?;
        let mut params = CertificateParams::new(Vec::new())
            .map_err(|err| GatewayError::Tls(format!("failed to init CA params: {err}")))?;
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.key_usages = vec![
            KeyUsagePurpose::KeyCertSign,
            KeyUsagePurpose::CrlSign,
            KeyUsagePurpose::DigitalSignature,
        ];
        params
            .distinguished_name
            .push(DnType::CommonName, "llm-gateway Ephemeral Proxy CA");
        params
            .distinguished_name
            .push(DnType::OrganizationName, "llm-gateway");

        if !allowed_hosts.is_empty() {
            params.name_constraints = Some(NameConstraints {
                permitted_subtrees: allowed_hosts
                    .iter()
                    .map(|h| GeneralSubtree::DnsName(strip_port(h).to_ascii_lowercase()))
                    .collect(),
                excluded_subtrees: Vec::new(),
            });
        }

        let ca_cert = params
            .self_signed(&ca_key)
            .map_err(|err| GatewayError::Tls(format!("failed to self-sign CA cert: {err}")))?;
        let cert_pem = ca_cert.pem();
        let key_pem = ca_key.serialize_pem();
        let ca_cert_der = ca_cert.der().clone();

        let authority = Self {
            issuer: Issuer::new(params, ca_key),
            name_constraints: name_constraints::read(&ca_cert_der)?,
            ca_cert_der,
            ca_cert_pem: cert_pem.clone(),
            cache: RwLock::new(HashMap::new()),
        };
        Ok((cert_pem, key_pem, authority))
    }

    /// Whether the CA's name constraints let clients accept its certificates for `host`.
    #[must_use]
    pub fn permits(&self, host: &str) -> bool {
        let Some(constraints) = &self.name_constraints else {
            return true;
        };
        let bare = strip_port(host).to_ascii_lowercase();
        let covers = |subtree: &GeneralSubtree| match subtree {
            GeneralSubtree::DnsName(name) => {
                let name = name.to_ascii_lowercase();
                bare.strip_suffix(name.as_str())
                    .is_some_and(|rest| rest.is_empty() || name.is_empty() || rest.ends_with('.'))
            }
            _ => false,
        };
        let names_dns = |subtree: &GeneralSubtree| matches!(subtree, GeneralSubtree::DnsName(_));
        let permitted = &constraints.permitted_subtrees;
        // Constraints on other kinds of name say nothing about DNS names.
        (!permitted.iter().any(names_dns) || permitted.iter().any(covers))
            && !constraints.excluded_subtrees.iter().any(covers)
    }

    /// Return the CA certificate PEM string.
    #[must_use]
    pub fn ca_cert_pem(&self) -> &str {
        &self.ca_cert_pem
    }

    /// Return the CA certificate DER bytes.
    #[must_use]
    pub fn ca_cert_der(&self) -> &CertificateDer<'static> {
        &self.ca_cert_der
    }

    /// Return (or dynamically sign and cache) a `rustls::ServerConfig` for `host`.
    pub async fn server_config_for_host(
        &self,
        host: &str,
    ) -> Result<Arc<rustls::ServerConfig>, GatewayError> {
        let bare_host = strip_port(host).to_ascii_lowercase();
        if bare_host.is_empty() {
            return Err(GatewayError::Tls("empty host for leaf cert".to_owned()));
        }

        {
            let guard = self.cache.read().await;
            if let Some(cfg) = guard.get(&bare_host) {
                return Ok(Arc::clone(cfg));
            }
        }

        let leaf_config = self.build_leaf_server_config(&bare_host)?;

        let mut guard = self.cache.write().await;
        if let Some(existing) = guard.get(&bare_host) {
            return Ok(Arc::clone(existing));
        }
        guard.insert(bare_host, Arc::clone(&leaf_config));
        Ok(leaf_config)
    }

    fn build_leaf_server_config(
        &self,
        bare_host: &str,
    ) -> Result<Arc<rustls::ServerConfig>, GatewayError> {
        let leaf_key = KeyPair::generate().map_err(|err| {
            GatewayError::Tls(format!(
                "failed to generate leaf key for {bare_host}: {err}"
            ))
        })?;
        let mut params = CertificateParams::new(vec![bare_host.to_owned()]).map_err(|err| {
            GatewayError::Tls(format!("failed to init leaf params for {bare_host}: {err}"))
        })?;
        params.is_ca = IsCa::NoCa;
        params.key_usages = vec![
            KeyUsagePurpose::DigitalSignature,
            KeyUsagePurpose::KeyEncipherment,
        ];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params
            .distinguished_name
            .push(DnType::CommonName, bare_host);

        let leaf_cert = params.signed_by(&leaf_key, &self.issuer).map_err(|err| {
            GatewayError::Tls(format!("failed to sign leaf cert for {bare_host}: {err}"))
        })?;

        let leaf_der = leaf_cert.der().clone();
        let key_der = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key.serialize_der()));

        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut server_config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|err| GatewayError::Tls(format!("failed to configure TLS versions: {err}")))?
            .with_no_client_auth()
            .with_single_cert(vec![leaf_der], key_der)
            .map_err(|err| {
                GatewayError::Tls(format!(
                    "failed to build ServerConfig for {bare_host}: {err}"
                ))
            })?;

        server_config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        Ok(Arc::new(server_config))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::RootCertStore;
    use tempfile::TempDir;

    #[test]
    fn intercepted_host_matching_normalizes_case_and_port() {
        for host in INTERCEPTED_HOSTS {
            assert!(is_intercepted_host(host));
            assert!(is_intercepted_host(&format!("{host}:443")));
            assert!(is_intercepted_host(&host.to_ascii_uppercase()));
        }
        assert!(!is_intercepted_host("example.com"));
        assert!(!is_intercepted_host("api.openai.com:443"));
        assert!(!is_intercepted_host("sub.api.anthropic.com"));
    }

    #[tokio::test]
    async fn ephemeral_ca_roundtrip_and_leaf_caching() -> Result<(), Box<dyn std::error::Error>> {
        let (cert_pem, key_pem, ca) = CertAuthority::generate_ephemeral_ca(&INTERCEPTED_HOSTS)?;
        assert!(cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(key_pem.contains("BEGIN PRIVATE KEY"));

        let cfg1 = ca.server_config_for_host("api.anthropic.com:443").await?;
        let cfg2 = ca.server_config_for_host("API.ANTHROPIC.COM").await?;
        assert!(Arc::ptr_eq(&cfg1, &cfg2));
        assert_eq!(
            cfg1.alpn_protocols,
            vec![b"h2".to_vec(), b"http/1.1".to_vec()]
        );

        let dir = TempDir::new()?;
        let cert_path = dir.path().join("ca.crt");
        let key_path = dir.path().join("ca.key");
        fs::write(&cert_path, &cert_pem)?;
        fs::write(&key_path, &key_pem)?;

        let reloaded = CertAuthority::from_pem_files(&cert_path, &key_path)?;
        let cfg3 = reloaded.server_config_for_host("chatgpt.com").await?;
        assert_eq!(
            cfg3.alpn_protocols,
            vec![b"h2".to_vec(), b"http/1.1".to_vec()]
        );

        let mut roots = RootCertStore::empty();
        roots.add(reloaded.ca_cert_der().clone())?;
        assert_eq!(roots.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn name_constrained_ca_enforces_permitted_subtrees()
    -> Result<(), Box<dyn std::error::Error>> {
        let (cert_pem, key_pem, ca) = CertAuthority::generate_ephemeral_ca(&["api.anthropic.com"])?;
        let mut reader = BufReader::new(cert_pem.as_bytes());
        let ca_der = rustls_pemfile::certs(&mut reader)
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .next()
            .ok_or("missing CA cert")?;

        // Verify raw X.509 extension OID for NameConstraints (2.5.29.30) is present in DER bytes
        // DER OID encoding for 2.5.29.30 is 0x55, 0x1d, 0x1e
        let nc_oid = [0x55_u8, 0x1d, 0x1e];
        assert!(
            ca_der.as_ref().windows(nc_oid.len()).any(|w| w == nc_oid),
            "CA certificate should contain NameConstraints extension"
        );
        let _cfg = ca.server_config_for_host("api.anthropic.com").await?;

        let reloaded = CertAuthority::from_pem_strs(&cert_pem, &key_pem)?;
        for ca in [&ca, &reloaded] {
            assert!(ca.permits("API.anthropic.com:443"));
            assert!(!ca.permits("api2.cursor.sh"));
            assert!(!ca.permits("evil-api.anthropic.com.example"));
            assert!(!ca.permits("notapi.anthropic.com"));
        }
        let (_, _, unconstrained) = CertAuthority::generate_ephemeral_ca(&[])?;
        assert!(unconstrained.permits("api2.cursor.sh"));
        Ok(())
    }

    /// A CA this code did not generate, with a key identifier that cannot be derived from
    /// its key and a subject that is not UTF-8. A client that trusts that exact certificate
    /// must accept the leaves issued after loading it.
    #[tokio::test]
    async fn loaded_ca_issues_leaves_that_chain_to_the_original_certificate()
    -> Result<(), Box<dyn std::error::Error>> {
        let key = KeyPair::generate()?;
        let mut params = CertificateParams::default();
        params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        params.key_identifier_method = rcgen::KeyIdMethod::PreSpecified(vec![0x5a; 20]);
        params.distinguished_name = rcgen::DistinguishedName::new();
        params.distinguished_name.push(
            DnType::CommonName,
            rcgen::DnValue::PrintableString("Existing Proxy CA".try_into()?),
        );
        params.name_constraints = Some(NameConstraints {
            permitted_subtrees: vec![GeneralSubtree::DnsName("api.anthropic.com".to_owned())],
            excluded_subtrees: Vec::new(),
        });
        let original = params.self_signed(&key)?;

        let ca = CertAuthority::from_pem_strs(&original.pem(), &key.serialize_pem())?;
        assert_eq!(ca.ca_cert_pem(), original.pem());
        assert_eq!(ca.ca_cert_der(), original.der());

        let mut roots = RootCertStore::empty();
        roots.add(original.der().clone())?;
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let client = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let server = ca.server_config_for_host("api.anthropic.com").await?;

        let (server_io, client_io) = tokio::io::duplex(16 * 1024);
        let name = rustls::pki_types::ServerName::try_from("api.anthropic.com")?;
        let (accepted, connected) = tokio::join!(
            tokio_rustls::TlsAcceptor::from(server).accept(server_io),
            tokio_rustls::TlsConnector::from(Arc::new(client)).connect(name, client_io),
        );
        accepted?;
        connected?;
        Ok(())
    }
}
