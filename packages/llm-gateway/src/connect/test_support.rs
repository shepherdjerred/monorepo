use super::*;
use crate::db_usage::{SessionUsageQuery, SessionUsageSummary};
use crate::types::limits::{LimitStore, RateOutcome, SharedBudget};
use crate::types::passthrough::UnrecordedReason;
use crate::types::{
    BudgetPeriod, BudgetPolicy, CapturedTurn, CreateVirtualKeyInput, KeepSaved, KillSwitch,
    KillSwitchScope, ModelAlias, Provider, ProviderPriority, QuotaSnapshot, RejectionReason,
    SpendEventRecord, SpendSummaryRow, TraceArchiveRow, TraceQuery, VirtualKeyRecord,
};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use rcgen::{CertificateParams, DnType, KeyPair};
use rustls::pki_types::PrivatePkcs8KeyDer;
use tokio::sync::{Mutex as AsyncMutex, Notify};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct MockSinkAndStore {
    pub(super) turns: AsyncMutex<Vec<CapturedTurn>>,
    pub(super) quotas: AsyncMutex<Vec<QuotaSnapshot>>,
    pub(super) spends: AsyncMutex<Vec<SpendEventRecord>>,
    pub(super) unrecorded: std::sync::Mutex<Vec<(String, UnrecordedReason)>>,
    recorded: Notify,
}

impl MockSinkAndStore {
    pub(super) async fn wait_for_turn_and_quota(&self) -> Result<(), Box<dyn std::error::Error>> {
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let notified = self.recorded.notified();
                if !self.turns.lock().await.is_empty() && !self.quotas.lock().await.is_empty() {
                    return;
                }
                notified.await;
            }
        })
        .await
        .map_err(|_| "timed out waiting for turn and quota".into())
    }

    pub(super) async fn wait_for_spend(&self) -> Result<(), Box<dyn std::error::Error>> {
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let notified = self.recorded.notified();
                if !self.spends.lock().await.is_empty() {
                    return;
                }
                notified.await;
            }
        })
        .await
        .map_err(|_| "timed out waiting for spend".into())
    }
}

#[async_trait]
impl TelemetrySink for MockSinkAndStore {
    async fn record_turn(&self, turn: CapturedTurn) {
        self.turns.lock().await.push(turn);
        self.recorded.notify_waiters();
    }
    async fn record_quota(&self, snapshot: QuotaSnapshot) {
        self.quotas.lock().await.push(snapshot);
        self.recorded.notify_waiters();
    }
    async fn record_budget_rejected(
        &self,
        _caller: &str,
        _provider: Provider,
        _reason: RejectionReason,
    ) {
    }
    fn record_unrecorded_tunnel(&self, host: &str, reason: UnrecordedReason) {
        if let Ok(mut unrecorded) = self.unrecorded.lock() {
            unrecorded.push((host.to_owned(), reason));
        }
    }
}

#[async_trait]
impl LimitStore for MockSinkAndStore {
    async fn list_shared_budgets(&self) -> Result<Vec<SharedBudget>, GatewayError> {
        Ok(Vec::new())
    }
    async fn upsert_shared_budget_with_enforcement(
        &self,
        _provider: Option<Provider>,
        _period: BudgetPeriod,
        _soft_limit_usd: Option<f64>,
        _hard_limit_usd: f64,
        _enforcement: crate::types::limits::SharedBudgetEnforcement,
    ) -> Result<SharedBudget, GatewayError> {
        Err(GatewayError::Internal("unused".to_owned()))
    }
    async fn provider_budget_debit_since(
        &self,
        _provider: Provider,
        _account: &str,
        _since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        Ok(0.0)
    }
    async fn shared_debit_since(
        &self,
        _provider: Option<Provider>,
        _since: DateTime<Utc>,
    ) -> Result<f64, GatewayError> {
        Ok(0.0)
    }
    async fn admit_request(
        &self,
        _key: &VirtualKeyRecord,
        _estimated_tokens: u64,
    ) -> Result<RateOutcome, GatewayError> {
        Err(GatewayError::Internal("unused".to_owned()))
    }
    async fn adjust_rate_tokens(
        &self,
        _key_id: Uuid,
        _bucket: Option<DateTime<Utc>>,
        _delta: i64,
    ) -> Result<(), GatewayError> {
        Ok(())
    }
}

#[async_trait]
impl GatewayStore for MockSinkAndStore {
    async fn health_check(&self) -> Result<(), GatewayError> {
        Ok(())
    }
    async fn find_virtual_key_by_hash(
        &self,
        _key_hash: &str,
    ) -> Result<Option<VirtualKeyRecord>, GatewayError> {
        Ok(None)
    }
    async fn list_virtual_keys(&self) -> Result<Vec<VirtualKeyRecord>, GatewayError> {
        Ok(Vec::new())
    }
    async fn create_virtual_key(
        &self,
        _input: CreateVirtualKeyInput,
        _key_prefix: String,
        _key_hash: String,
    ) -> Result<VirtualKeyRecord, GatewayError> {
        Err(GatewayError::Internal("unused".to_owned()))
    }
    async fn set_virtual_key_enabled(&self, _id: Uuid, _enabled: bool) -> Result<(), GatewayError> {
        Ok(())
    }
    async fn list_budgets(&self, _key_id: Option<Uuid>) -> Result<Vec<BudgetPolicy>, GatewayError> {
        Ok(Vec::new())
    }
    async fn upsert_budget(
        &self,
        _key_id: Uuid,
        _period: BudgetPeriod,
        _soft_limit_usd: Option<f64>,
        _hard_limit_usd: f64,
    ) -> Result<BudgetPolicy, GatewayError> {
        Err(GatewayError::Internal("unused".to_owned()))
    }
    async fn spend_since(&self, _key_id: Uuid, _since: DateTime<Utc>) -> Result<f64, GatewayError> {
        Ok(0.0)
    }
    async fn record_spend(&self, event: SpendEventRecord) -> Result<(), GatewayError> {
        self.spends.lock().await.push(event);
        self.recorded.notify_waiters();
        Ok(())
    }
    async fn summarize_spend(
        &self,
        _since: DateTime<Utc>,
    ) -> Result<Vec<SpendSummaryRow>, GatewayError> {
        Ok(Vec::new())
    }
    async fn summarize_session_usage(
        &self,
        _query: SessionUsageQuery,
    ) -> Result<Vec<SessionUsageSummary>, GatewayError> {
        Ok(Vec::new())
    }
    async fn list_aliases(&self) -> Result<Vec<ModelAlias>, GatewayError> {
        Ok(Vec::new())
    }
    async fn update_alias(
        &self,
        alias: ModelAlias,
        _keep: KeepSaved,
    ) -> Result<ModelAlias, GatewayError> {
        Ok(alias)
    }
    async fn delete_alias(&self, _alias: &str) -> Result<(), GatewayError> {
        Ok(())
    }
    async fn list_kill_switches(&self) -> Result<Vec<KillSwitch>, GatewayError> {
        Ok(Vec::new())
    }
    async fn upsert_kill_switch(
        &self,
        _scope: KillSwitchScope,
        _target: String,
        _reason: String,
        _active: bool,
    ) -> Result<KillSwitch, GatewayError> {
        Err(GatewayError::Internal("unused".to_owned()))
    }
    async fn upsert_quota_snapshot(&self, snapshot: QuotaSnapshot) -> Result<(), GatewayError> {
        let _ = snapshot;
        Ok(())
    }
    async fn list_quotas(&self) -> Result<Vec<QuotaSnapshot>, GatewayError> {
        Ok(Vec::new())
    }
    async fn list_priorities(&self) -> Result<Vec<ProviderPriority>, GatewayError> {
        Ok(Vec::new())
    }
    async fn set_priority(&self, _provider: Provider, _priority: i32) -> Result<(), GatewayError> {
        Ok(())
    }
    async fn record_trace_archive(&self, _row: TraceArchiveRow) -> Result<(), GatewayError> {
        Ok(())
    }
    async fn query_traces(&self, _query: TraceQuery) -> Result<Vec<TraceArchiveRow>, GatewayError> {
        Ok(Vec::new())
    }
}

pub(super) fn build_mock_upstream_tls(
    host: &str,
) -> Result<(Arc<rustls::ServerConfig>, Arc<rustls::ClientConfig>), Box<dyn std::error::Error>> {
    let key = KeyPair::generate()?;
    let mut params = CertificateParams::new(vec![host.to_owned()])?;
    params.distinguished_name.push(DnType::CommonName, host);
    let cert = params.self_signed(&key)?;
    let cert_der = cert.der().clone();
    let key_der =
        rustls::pki_types::PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der()));

    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let mut server_cfg = rustls::ServerConfig::builder_with_provider(Arc::clone(&provider))
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![cert_der.clone()], key_der)?;
    server_cfg.alpn_protocols = vec![b"http/1.1".to_vec()];

    let mut roots = RootCertStore::empty();
    roots.add(cert_der)?;
    let client_cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();

    Ok((Arc::new(server_cfg), Arc::new(client_cfg)))
}

pub(super) fn client_config_trusting_ca(
    ca: &CertAuthority,
) -> Result<Arc<rustls::ClientConfig>, Box<dyn std::error::Error>> {
    let mut roots = RootCertStore::empty();
    roots.add(ca.ca_cert_der().clone())?;
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let mut cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(cfg))
}
