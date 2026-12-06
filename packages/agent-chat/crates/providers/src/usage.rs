//! Read-only subscription queries. Account keys and observations live in the
//! owning registry, never in a transcript, SQLite, or an API response.
mod decode;
mod reader;
#[cfg(test)]
mod tests;

use crate::{Protocol, Registry};
use agent_chat_core::{ProviderUsage, UsageStatus, UsageWindow};
use std::{
    hash::{BuildHasher, RandomState},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const TTL: Duration = Duration::from_secs(30);

struct Completed {
    at: Instant,
    value: ProviderUsage,
    fetched: bool,
}

#[derive(Default)]
pub(super) struct Cache {
    hasher: RandomState,
    scope: Option<u64>,
    success: Option<(Instant, ProviderUsage)>,
    last: Option<Completed>,
}
impl Cache {
    fn identify(&mut self, identity: Option<(&str, &str, &str)>) {
        let next = identity.map(|fields| self.hasher.hash_one(fields));
        if next.is_none() || self.scope != next {
            self.success = None;
        }
        self.scope = next;
    }
    fn fresh(&self, refresh: bool) -> Option<ProviderUsage> {
        if refresh
            || self.scope.is_none()
            || self
                .last
                .as_ref()
                .is_some_and(|last| last.value.status != UsageStatus::Current)
        {
            return None;
        }
        self.success
            .as_ref()
            .filter(|(at, _)| at.elapsed() < TTL)
            .map(|(_, value)| value.clone())
    }
    fn result(
        &mut self,
        provider: &str,
        scoped: bool,
        result: Result<Reading, Failure>,
    ) -> ProviderUsage {
        match result {
            Ok(Reading::Known(value)) => value,
            Ok(Reading::Windows(windows, observed_at)) => {
                let value = ProviderUsage {
                    provider_id: provider.into(),
                    windows,
                    observed_at: Some(observed_at.unwrap_or_else(now)),
                    status: UsageStatus::Current,
                    message: None,
                };
                if scoped && self.scope.is_some() {
                    self.success = Some((Instant::now(), value.clone()));
                }
                value
            }
            Err(error) => {
                if !scoped
                    || matches!(
                        error,
                        Failure::Unsupported
                            | Failure::SignIn
                            | Failure::Changed
                            | Failure::NoWindows
                    )
                {
                    self.identify(None);
                } else if let Some((_, old)) = &self.success {
                    let mut stale = old.clone();
                    stale.status = UsageStatus::Stale;
                    stale.message = Some(error.message().into());
                    return stale;
                }
                empty(provider, error)
            }
        }
    }
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
enum Reading {
    Known(ProviderUsage),
    Windows(Vec<UsageWindow>, Option<u64>),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Failure {
    Unsupported,
    SignIn,
    Changed,
    Missing,
    Offline,
    Timeout,
    Invalid,
    NoWindows,
}
impl Failure {
    fn message(self) -> &'static str {
        match self {
            Self::Unsupported => "This provider does not support subscription usage queries.",
            Self::SignIn => "Sign in to a subscription account in the provider's CLI.",
            Self::Changed => "The provider account changed during the usage read.",
            Self::Missing => "The provider executable is unavailable on this host.",
            Self::Offline => "The provider could not refresh subscription usage.",
            Self::Timeout => "The provider timed out while reading subscription usage.",
            Self::Invalid => "The provider returned an unreadable usage response.",
            Self::NoWindows => "The provider did not report a subscription allowance.",
        }
    }
}
fn empty(id: &str, error: Failure) -> ProviderUsage {
    ProviderUsage {
        provider_id: id.into(),
        windows: vec![],
        observed_at: None,
        status: if error == Failure::Unsupported {
            UsageStatus::Unsupported
        } else {
            UsageStatus::Unavailable
        },
        message: Some(error.message().into()),
    }
}
impl Registry {
    /// Read this host's provider-reported subscription allowance without starting a chat or a turn.
    /// A refresh bypasses the short-lived cache but still joins an in-progress read.
    pub async fn usage(&self, id: &str, refresh: bool) -> Option<ProviderUsage> {
        let index = self.providers.iter().position(|p| p.id == id)?;
        let program = &self.programs[index];
        if program.protocol == Protocol::Acp {
            return Some(empty(id, Failure::Unsupported));
        }
        if !self.providers[index].available {
            return Some(empty(id, Failure::Missing));
        }
        let started = Instant::now();
        let mut cache = program.usage.lock().await;
        if let Some(last) = &cache.last
            && last.at >= started
            && (!refresh || last.fetched)
        {
            return Some(last.value.clone());
        }
        let mut verified = false;
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            reader::fetch(program, &mut cache, &mut verified, refresh),
        )
        .await
        .unwrap_or(Err(Failure::Timeout));
        let fetched = !matches!(result, Ok(Reading::Known(_)));
        let value = cache.result(id, verified, result);
        cache.last = Some(Completed {
            at: Instant::now(),
            value: value.clone(),
            fetched,
        });
        Some(value)
    }
}
