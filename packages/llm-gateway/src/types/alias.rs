use super::{GatewayError, Provider, RecordedProvider};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// Statuses with which a provider says it did not do the work. 408 and 504 are left out: the
/// provider may have run the request, and a second provider would then charge for it again.
pub const RETRYABLE_STATUSES: [u16; 5] = [429, 500, 502, 503, 529];
const MAX_FALLBACKS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FallbackTarget {
    pub provider: RecordedProvider,
    pub model: String,
}

/// A model at a provider the gateway can call.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RouteTarget {
    pub provider: Provider,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelAlias {
    pub alias: String,
    pub target_provider: RecordedProvider,
    pub target_model: String,
    /// One fallback, used only while `fallback_chain` is empty.
    pub fallback_provider: Option<RecordedProvider>,
    pub fallback_model: Option<String>,
    /// Targets to try in order after the first one fails.
    #[serde(default)]
    pub fallback_chain: Vec<FallbackTarget>,
    #[serde(default = "default_retry_statuses")]
    pub retry_on_statuses: Vec<u16>,
    pub enabled: bool,
    pub updated_at: DateTime<Utc>,
}

#[must_use]
pub fn default_retry_statuses() -> Vec<u16> {
    RETRYABLE_STATUSES.to_vec()
}

/// What an update did not mention, and so must not change.
#[derive(Debug, Clone, Copy, Default)]
pub struct KeepSaved {
    pub fallback_chain: bool,
    pub retry_on_statuses: bool,
}

impl ModelAlias {
    pub(crate) fn active_target(&self) -> Result<Provider, GatewayError> {
        match self.target_provider {
            RecordedProvider::Active(provider) => Ok(provider),
            retired => Err(GatewayError::BadRequest(format!(
                "model alias '{}' targets retired provider '{}'",
                self.alias,
                retired.as_str()
            ))),
        }
    }

    /// The targets to try after the first, without any whose provider is retired.
    pub(crate) fn fallbacks(&self) -> Vec<RouteTarget> {
        let active = |provider, model: &String| match provider {
            RecordedProvider::Active(provider) => Some(RouteTarget {
                provider,
                model: model.clone(),
            }),
            RecordedProvider::Retired(_) => None,
        };
        if self.fallback_chain.is_empty() {
            return self
                .fallback_provider
                .zip(self.fallback_model.as_ref())
                .and_then(|(provider, model)| active(provider, model))
                .into_iter()
                .collect();
        }
        self.fallback_chain
            .iter()
            .filter_map(|target| active(target.provider, &target.model))
            .collect()
    }

    pub(crate) fn check_routing(&self) -> Result<(), GatewayError> {
        let invalid = |message: String| Err(GatewayError::BadRequest(message));
        if self.fallback_chain.len() > MAX_FALLBACKS {
            return invalid(format!(
                "fallback_chain has more than {MAX_FALLBACKS} targets"
            ));
        }
        if self.fallback_provider.is_some() != self.fallback_model.is_some() {
            return invalid("fallback_provider and fallback_model need each other".to_owned());
        }
        if self
            .fallback_model
            .as_ref()
            .is_some_and(|model| model.trim().is_empty())
        {
            return invalid("fallback_model must not be empty".to_owned());
        }
        if self.fallback_chain.iter().any(|t| {
            t.model.trim().is_empty() || matches!(t.provider, RecordedProvider::Retired(_))
        }) {
            return invalid("fallback_chain needs a model and a current provider".to_owned());
        }
        if let Some(status) = self
            .retry_on_statuses
            .iter()
            .find(|status| !RETRYABLE_STATUSES.contains(status))
        {
            return invalid(format!(
                "retry_on_statuses must be among {RETRYABLE_STATUSES:?}, not {status}"
            ));
        }
        Ok(())
    }
}
