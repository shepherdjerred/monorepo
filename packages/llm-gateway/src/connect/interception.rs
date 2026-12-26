//! Decides whether a CONNECT tunnel is decrypted and recorded, or passed on as it is.

use super::ConnectProxyState;
use crate::tls::is_intercepted_host;
use crate::types::GatewayError;
use crate::types::passthrough::{PassthroughStore, UnrecordedReason};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

const LOOKUP_TIMEOUT: Duration = Duration::from_secs(2);

/// The operator's passthrough list, read for each connection so that a change needs no restart.
#[derive(Default)]
pub struct Passthroughs {
    store: Option<Arc<dyn PassthroughStore>>,
    /// The last list read, which stays in force while the store cannot be reached.
    last: Mutex<Vec<String>>,
}

impl Passthroughs {
    /// Fails if the list cannot be read, since listed hosts would be decrypted until it could.
    pub async fn load(store: Arc<dyn PassthroughStore>) -> Result<Self, GatewayError> {
        let entries = store.list_passthroughs().await?;
        Ok(Self {
            store: Some(store),
            last: Mutex::new(entries.into_iter().map(|entry| entry.host).collect()),
        })
    }

    async fn contains(&self, host: &str) -> bool {
        let Some(store) = &self.store else {
            return false;
        };
        let listed = tokio::time::timeout(LOOKUP_TIMEOUT, store.list_passthroughs()).await;
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        match listed {
            Ok(Ok(entries)) => *last = entries.into_iter().map(|entry| entry.host).collect(),
            Ok(Err(err)) => {
                tracing::warn!(error = %err, "passthrough hosts unavailable; using the last list");
            }
            Err(_) => tracing::warn!("passthrough hosts timed out; using the last list"),
        }
        last.iter().any(|entry| entry == host)
    }
}

/// Whether to decrypt this tunnel. A subscription host that is not decrypted is counted.
pub(super) async fn intercepts(state: &ConnectProxyState, host: &str, caller: &str) -> bool {
    if !is_intercepted_host(host) {
        tracing::info!(host, caller, "blind CONNECT tunnel");
        return false;
    }
    let reason = if state.passthroughs.contains(host).await {
        UnrecordedReason::Passthrough
    } else if !state.cert_authority.permits(host) {
        UnrecordedReason::CaNotPermitted
    } else {
        return true;
    };
    let why = reason.as_str();
    tracing::warn!(
        host,
        caller,
        reason = why,
        "subscription traffic is not recorded"
    );
    state.telemetry.record_unrecorded_tunnel(host, reason);
    false
}
