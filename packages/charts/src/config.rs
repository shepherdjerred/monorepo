use std::path::{Path, PathBuf};

use crate::auth::{BasicAuthCredentials, YankToken};
use crate::error::AppError;
use crate::quota::QuotaEnforcement;
use crate::yank::{ReferenceCheckEndpoint, ReferenceChecker};

pub const DEFAULT_HOST: &str = "0.0.0.0";
pub const DEFAULT_PORT: u16 = 7370;
pub const DEFAULT_DATA_DIR: &str = "/var/lib/charts";
pub const DEFAULT_STATIC_DIR: &str = "/usr/share/charts/client";
pub const FALLBACK_STATIC_DIR: &str = "dist/client";
/// 7.5 GiB, the deployed limit: below the usable size of an 8 GiB volume.
pub const DEFAULT_QUOTA_BYTES: u64 = 8_053_063_680;

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub static_dir: PathBuf,
    pub quota_bytes: u64,
    pub quota_enforcement: QuotaEnforcement,
    pub basic_auth: Option<BasicAuthCredentials>,
    pub yank_token: Option<YankToken>,
    pub reference_checker: ReferenceChecker,
}

impl Config {
    pub fn from_env() -> Result<Self, AppError> {
        let host = non_empty_env("HOST").unwrap_or_else(|| DEFAULT_HOST.to_owned());

        let port = match non_empty_env("PORT") {
            Some(raw) => raw
                .parse::<u16>()
                .map_err(|err| AppError::Config(format!("invalid PORT value '{raw}': {err}")))?,
            None => DEFAULT_PORT,
        };

        let data_dir = non_empty_env("CHARTS_DATA_DIR")
            .map_or_else(|| PathBuf::from(DEFAULT_DATA_DIR), PathBuf::from);

        let static_dir = resolve_static_dir(non_empty_env("CHARTS_STATIC_DIR").as_deref());

        let quota_bytes = match non_empty_env("CHARTS_QUOTA_BYTES") {
            Some(raw) => raw.parse::<u64>().map_err(|err| {
                AppError::Config(format!("invalid CHARTS_QUOTA_BYTES value '{raw}': {err}"))
            })?,
            None => DEFAULT_QUOTA_BYTES,
        };

        let quota_enforcement = QuotaEnforcement::from_bootstrap(
            non_empty_env("FEATURE_FLAGS_MODE").as_deref(),
            non_empty_env("FLAGS_URL").as_deref(),
            non_empty_env("FLAGS_DEPLOYMENT").as_deref(),
        )?;

        let basic_auth = resolve_basic_auth()?;
        let yank_token = resolve_yank_token(basic_auth.as_ref())?;
        let reference_checker = resolve_reference_checker()?;

        Ok(Self {
            host,
            port,
            data_dir,
            static_dir,
            quota_bytes,
            quota_enforcement,
            basic_auth,
            yank_token,
            reference_checker,
        })
    }
}

pub fn resolve_static_dir(configured: Option<&str>) -> PathBuf {
    if let Some(explicit) = configured {
        let candidate = PathBuf::from(explicit);
        if candidate.exists() || explicit != DEFAULT_STATIC_DIR {
            return candidate;
        }
    }
    let default_path = Path::new(DEFAULT_STATIC_DIR);
    if default_path.exists() {
        return default_path.to_path_buf();
    }
    PathBuf::from(FALLBACK_STATIC_DIR)
}

fn resolve_basic_auth() -> Result<Option<BasicAuthCredentials>, AppError> {
    let user = non_empty_env("CHARTS_BASIC_AUTH_USER");
    let password =
        resolve_secret_env_or_file("CHARTS_BASIC_AUTH_PASS", "CHARTS_BASIC_AUTH_PASS_FILE")?;

    match (user, password) {
        (Some(u), Some(p)) => Ok(Some(BasicAuthCredentials::new(&u, &p))),
        (None, None) => Ok(None),
        (Some(_), None) => Err(AppError::Config(
            "CHARTS_BASIC_AUTH_USER is set without CHARTS_BASIC_AUTH_PASS or CHARTS_BASIC_AUTH_PASS_FILE".to_owned(),
        )),
        (None, Some(_)) => Err(AppError::Config(
            "CHARTS_BASIC_AUTH_PASS is set without CHARTS_BASIC_AUTH_USER".to_owned(),
        )),
    }
}

fn resolve_yank_token(
    basic_auth: Option<&BasicAuthCredentials>,
) -> Result<Option<YankToken>, AppError> {
    let Some(secret) = resolve_secret_env_or_file("CHARTS_YANK_TOKEN", "CHARTS_YANK_TOKEN_FILE")?
    else {
        return Ok(None);
    };
    let token = YankToken::new(&secret);
    if let Some(basic) = basic_auth
        && token.matches_basic_auth(basic)
    {
        return Err(AppError::Config(
            "CHARTS_YANK_TOKEN must be distinct from CHARTS_BASIC_AUTH_PASS".to_owned(),
        ));
    }
    Ok(Some(token))
}

fn resolve_reference_checker() -> Result<ReferenceChecker, AppError> {
    let unified_url = non_empty_env("CHARTS_REFERENCE_CHECK_URL");
    let delivery_url = non_empty_env("CHARTS_DELIVERY_REF_CHECK_URL");
    let argo_url = non_empty_env("CHARTS_ARGO_REF_CHECK_URL");

    let mut endpoints = Vec::new();
    if let Some(url) = unified_url {
        let token = resolve_secret_env_or_file(
            "CHARTS_REFERENCE_CHECK_TOKEN",
            "CHARTS_REFERENCE_CHECK_TOKEN_FILE",
        )?;
        endpoints.push(ReferenceCheckEndpoint::new("reference-check", url, token));
    }

    match (delivery_url, argo_url) {
        (Some(d_url), Some(a_url)) => {
            let d_token = resolve_secret_env_or_file(
                "CHARTS_DELIVERY_REF_CHECK_TOKEN",
                "CHARTS_DELIVERY_REF_CHECK_TOKEN_FILE",
            )?;
            let a_token = resolve_secret_env_or_file(
                "CHARTS_ARGO_REF_CHECK_TOKEN",
                "CHARTS_ARGO_REF_CHECK_TOKEN_FILE",
            )?;
            endpoints.push(ReferenceCheckEndpoint::new("delivery", d_url, d_token));
            endpoints.push(ReferenceCheckEndpoint::new("argo", a_url, a_token));
        }
        (Some(_), None) => {
            return Err(AppError::Config(
                "CHARTS_DELIVERY_REF_CHECK_URL is set without CHARTS_ARGO_REF_CHECK_URL".to_owned(),
            ));
        }
        (None, Some(_)) => {
            return Err(AppError::Config(
                "CHARTS_ARGO_REF_CHECK_URL is set without CHARTS_DELIVERY_REF_CHECK_URL".to_owned(),
            ));
        }
        (None, None) => {}
    }

    if endpoints.is_empty() {
        Ok(ReferenceChecker::unconfigured())
    } else {
        Ok(ReferenceChecker::from_endpoints(endpoints))
    }
}

fn resolve_secret_env_or_file(
    env_name: &str,
    file_env_name: &str,
) -> Result<Option<String>, AppError> {
    let env_val = non_empty_env(env_name);
    let file_val = non_empty_env(file_env_name);
    match (env_val, file_val) {
        (Some(secret), _) => Ok(Some(secret)),
        (None, Some(file_path)) => {
            let raw = std::fs::read_to_string(&file_path).map_err(|err| {
                AppError::Config(format!(
                    "failed to read {file_env_name} '{file_path}': {err}"
                ))
            })?;
            let trimmed = raw.trim_end_matches(['\r', '\n']).to_owned();
            if trimmed.is_empty() {
                return Err(AppError::Config(format!(
                    "{file_env_name} '{file_path}' is empty"
                )));
            }
            Ok(Some(trimmed))
        }
        (None, None) => Ok(None),
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}
