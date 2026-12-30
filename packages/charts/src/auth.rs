use axum::http::{HeaderMap, header};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;

use crate::error::AppError;

#[derive(Clone)]
pub struct BasicAuthCredentials {
    user_sha256: [u8; 32],
    pass_sha256: [u8; 32],
}

impl std::fmt::Debug for BasicAuthCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BasicAuthCredentials")
            .field("configured", &true)
            .finish()
    }
}

impl BasicAuthCredentials {
    pub fn new(username: &str, password: &str) -> Self {
        Self {
            user_sha256: sha256_bytes(username.as_bytes()),
            pass_sha256: sha256_bytes(password.as_bytes()),
        }
    }

    pub fn verify_header(&self, authorization_value: &str) -> bool {
        let Some(encoded) = strip_basic_scheme(authorization_value) else {
            return false;
        };
        let Ok(decoded) = STANDARD.decode(encoded.trim()) else {
            return false;
        };
        let Ok(credentials) = std::str::from_utf8(&decoded) else {
            return false;
        };
        let Some((provided_user, provided_pass)) = credentials.split_once(':') else {
            return false;
        };

        let user_hash = sha256_bytes(provided_user.as_bytes());
        let pass_hash = sha256_bytes(provided_pass.as_bytes());

        let user_ok = user_hash.ct_eq(&self.user_sha256);
        let pass_ok = pass_hash.ct_eq(&self.pass_sha256);
        bool::from(user_ok & pass_ok)
    }

    pub fn matches_password_hash(&self, hash: &[u8; 32]) -> bool {
        bool::from(self.pass_sha256.ct_eq(hash))
    }
}

/// Separate bearer credential required for chart yank / unyank operations.
#[derive(Clone)]
pub struct YankToken {
    token_sha256: [u8; 32],
}

impl std::fmt::Debug for YankToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("YankToken")
            .field("configured", &true)
            .finish()
    }
}

impl YankToken {
    pub fn new(token: &str) -> Self {
        Self {
            token_sha256: sha256_bytes(token.as_bytes()),
        }
    }

    pub fn verify_header(&self, authorization_value: &str) -> bool {
        let Some(token) = strip_bearer_scheme(authorization_value) else {
            return false;
        };
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return false;
        }
        let provided_hash = sha256_bytes(trimmed.as_bytes());
        bool::from(provided_hash.ct_eq(&self.token_sha256))
    }

    pub fn matches_basic_auth(&self, basic: &BasicAuthCredentials) -> bool {
        basic.matches_password_hash(&self.token_sha256)
    }
}

fn strip_bearer_scheme(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    let (scheme, rest) = trimmed.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("bearer") {
        Some(rest)
    } else {
        None
    }
}

fn strip_basic_scheme(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    let (scheme, rest) = trimmed.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("basic") {
        Some(rest)
    } else {
        None
    }
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(input);
    let mut out = [0_u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Verifies HTTP Basic Auth against the configured publisher credentials.
pub fn verify_request_auth(
    headers: &HeaderMap,
    configured: Option<&BasicAuthCredentials>,
) -> Result<(), AppError> {
    let Some(credentials) = configured else {
        return Err(AppError::Unauthorized);
    };
    let Some(raw_header) = headers.get(header::AUTHORIZATION) else {
        return Err(AppError::Unauthorized);
    };
    let Ok(header_str) = raw_header.to_str() else {
        return Err(AppError::Unauthorized);
    };
    if !credentials.verify_header(header_str) {
        return Err(AppError::Unauthorized);
    }
    Ok(())
}

/// Verifies HTTP Bearer auth against the dedicated yank credential.
///
/// Returns `503 Service Unavailable` when yank is unconfigured, `401 Unauthorized`
/// when no `Authorization` header is sent, and `403 Forbidden` when credentials are
/// invalid or use the wrong scheme (such as upload Basic auth).
pub fn verify_yank_auth(
    headers: &HeaderMap,
    configured: Option<&YankToken>,
) -> Result<(), AppError> {
    let Some(token) = configured else {
        return Err(AppError::Unavailable(
            "chart yank is disabled: CHARTS_YANK_TOKEN is not configured".to_owned(),
        ));
    };
    let Some(raw_header) = headers.get(header::AUTHORIZATION) else {
        return Err(AppError::YankUnauthorized);
    };
    let Ok(header_str) = raw_header.to_str() else {
        return Err(AppError::Forbidden("invalid yank credentials".to_owned()));
    };
    if !token.verify_header(header_str) {
        return Err(AppError::Forbidden("invalid yank credentials".to_owned()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::http::{HeaderMap, HeaderValue, header};

    use super::{BasicAuthCredentials, YankToken, verify_yank_auth};
    use crate::error::AppError;

    #[test]
    fn verifies_matching_and_rejects_mismatching_credentials() {
        let creds = BasicAuthCredentials::new("publisher", "s3cr3t:with:colons");
        let valid = format!(
            "Basic {}",
            base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                "publisher:s3cr3t:with:colons"
            )
        );
        let wrong_pass = format!(
            "Basic {}",
            base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                "publisher:wrong"
            )
        );
        let wrong_user = format!(
            "Basic {}",
            base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                "other:s3cr3t:with:colons"
            )
        );

        assert!(creds.verify_header(&valid));
        assert!(creds.verify_header(&valid.replacen("Basic", "basic", 1)));
        assert!(!creds.verify_header(&wrong_pass));
        assert!(!creds.verify_header(&wrong_user));
        assert!(!creds.verify_header("Bearer token"));
        assert!(!creds.verify_header("Basic !!!not-base64!!!"));
    }

    #[test]
    fn verifies_yank_bearer_token_and_rejects_missing_or_wrong_credentials() {
        let token = YankToken::new("yank-only-secret");
        assert!(token.verify_header("Bearer yank-only-secret"));
        assert!(token.verify_header("bearer yank-only-secret"));
        assert!(!token.verify_header("Bearer wrong-secret"));
        assert!(!token.verify_header("Bearer "));
        assert!(!token.verify_header("Basic eWFuazp5YW5r"));

        let empty = HeaderMap::new();
        assert!(matches!(
            verify_yank_auth(&empty, None),
            Err(AppError::Unavailable(_))
        ));
        assert!(matches!(
            verify_yank_auth(&empty, Some(&token)),
            Err(AppError::YankUnauthorized)
        ));

        let mut wrong = HeaderMap::new();
        if let Ok(val) = HeaderValue::from_str("Bearer wrong") {
            wrong.insert(header::AUTHORIZATION, val);
        }
        assert!(matches!(
            verify_yank_auth(&wrong, Some(&token)),
            Err(AppError::Forbidden(_))
        ));

        let mut valid = HeaderMap::new();
        if let Ok(val) = HeaderValue::from_str("Bearer yank-only-secret") {
            valid.insert(header::AUTHORIZATION, val);
        }
        assert!(verify_yank_auth(&valid, Some(&token)).is_ok());

        let same_pass = BasicAuthCredentials::new("ci", "yank-only-secret");
        let diff_pass = BasicAuthCredentials::new("ci", "upload-secret");
        assert!(token.matches_basic_auth(&same_pass));
        assert!(!token.matches_basic_auth(&diff_pass));
    }
}
