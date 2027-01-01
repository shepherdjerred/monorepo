//! A gateway on loopback in front of a mock upstream, with recorded telemetry and spend.

use super::tests::{RecordingTelemetry, load_test_catalog, test_config};
use super::*;
use crate::auth::generate_virtual_key;
use crate::config::UpstreamUrls;
use crate::db::MemoryStore;
use crate::types::CapturedTurn;
use crate::types::limits::LimitStore;
use crate::types::{
    BudgetPeriod, CreateVirtualKeyInput, FallbackTarget, KillSwitchScope, ModelAlias,
    SpendEventRecord, default_retry_statuses,
};
use axum::http::HeaderValue;
use futures_util::StreamExt;
use serde_json::Value;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

type BoxError = Box<dyn std::error::Error>;

pub(super) type RealtimeClient =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

pub(super) struct Gateway {
    addr: std::net::SocketAddr,
    key: String,
    key_id: Uuid,
    store: Arc<MemoryStore>,
    telemetry: Arc<RecordingTelemetry>,
    pub(super) lifecycle: Lifecycle,
    client: reqwest::Client,
}

impl Gateway {
    pub(super) async fn start(upstream: Router) -> Result<Self, BoxError> {
        Self::start_for_models(upstream, &[]).await
    }

    pub(super) async fn start_for_models(
        upstream: Router,
        models: &[&str],
    ) -> Result<Self, BoxError> {
        Self::build(upstream, models, load_test_catalog()?, |_| {}).await
    }

    pub(super) async fn start_with_catalog(
        upstream: Router,
        catalog: ModelCatalog,
    ) -> Result<Self, BoxError> {
        Self::build(upstream, &[], catalog, |_| {}).await
    }

    /// Start with a configuration that differs from the usual one.
    pub(super) async fn start_with(
        upstream: Router,
        adjust: impl FnOnce(&mut GatewayConfig),
    ) -> Result<Self, BoxError> {
        Self::build(upstream, &[], load_test_catalog()?, adjust).await
    }

    /// Reach OpenAI at `address` and everyone else at `upstream`.
    pub(super) async fn start_with_openai_at(
        address: std::net::SocketAddr,
        upstream: Router,
    ) -> Result<Self, BoxError> {
        Self::start_with(upstream, |config| {
            config.upstream_urls.openai = format!("http://{address}");
        })
        .await
    }

    async fn build(
        upstream: Router,
        models: &[&str],
        catalog: ModelCatalog,
        adjust: impl FnOnce(&mut GatewayConfig),
    ) -> Result<Self, BoxError> {
        let upstream_addr = serve(upstream).await?;
        let store = Arc::new(MemoryStore::new());
        let (key, prefix, digest) = generate_virtual_key();
        let record = store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "recorder".to_owned(),
                    workload: "ci".to_owned(),
                    owner: "tests".to_owned(),
                    allowed_providers: Vec::new(),
                    allowed_models: models.iter().map(|m| (*m).to_owned()).collect(),
                    rpm_limit: None,
                    tpm_limit: None,
                    expires_at: None,
                    ..Default::default()
                },
                prefix,
                digest,
            )
            .await?;
        let base = format!("http://{upstream_addr}");
        let mut config = test_config(base.clone());
        config.upstream_urls = UpstreamUrls {
            openai: base.clone(),
            anthropic: base.clone(),
            google: base.clone(),
            groq: base,
        };
        adjust(&mut config);
        let telemetry = Arc::new(RecordingTelemetry::default());
        let catalog = Arc::new(catalog);
        let state = ReverseProxyState::new(
            Arc::new(config),
            store.clone(),
            Arc::new(PolicyEngine::new(store.clone()).with_catalog(catalog.clone())),
            catalog,
            telemetry.clone(),
        )?;
        let lifecycle = state.lifecycle.clone();
        let addr = serve(router(Arc::new(state))).await?;
        Ok(Self {
            addr,
            key,
            key_id: record.id,
            store,
            telemetry,
            lifecycle,
            client: reqwest::Client::new(),
        })
    }

    pub(super) async fn post(
        &self,
        path: &str,
        content_type: &str,
        body: Vec<u8>,
    ) -> Result<reqwest::Response, BoxError> {
        Ok(self
            .client
            .post(format!("http://{}{path}", self.addr))
            .header("authorization", format!("Bearer {}", self.key))
            .header("content-type", content_type)
            .body(body)
            .send()
            .await?)
    }

    pub(super) async fn post_json(&self, path: &str, body: &Value) -> Result<String, BoxError> {
        let resp = self
            .post(path, "application/json", serde_json::to_vec(body)?)
            .await?;
        Ok(resp.text().await?)
    }

    pub(super) async fn get(&self, path: &str) -> Result<String, BoxError> {
        let resp = self
            .client
            .get(format!("http://{}{path}", self.addr))
            .header("authorization", format!("Bearer {}", self.key))
            .send()
            .await?;
        Ok(resp.text().await?)
    }

    pub(super) async fn realtime_first_text(&self, query: &str) -> Result<String, BoxError> {
        let mut ws = self.realtime(query).await?;
        let text = ws.next().await.ok_or("no realtime frame")??.into_text()?;
        let _ = ws.close(None).await;
        Ok(text.as_str().to_owned())
    }

    pub(super) async fn realtime(&self, query: &str) -> Result<RealtimeClient, BoxError> {
        let mut req =
            format!("ws://{}/openai/v1/realtime{query}", self.addr).into_client_request()?;
        req.headers_mut().insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {}", self.key))?,
        );
        Ok(tokio_tungstenite::connect_async(req).await?.0)
    }

    /// Wait for the next recorded turn and take it.
    pub(super) async fn turn(&self) -> Result<CapturedTurn, BoxError> {
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let notified = self.telemetry.turn_notify.notified();
                let popped = self.telemetry.turns.lock().await.pop();
                if let Some(turn) = popped {
                    return turn;
                }
                notified.await;
            }
        })
        .await
        .map_err(|_| "no turn was recorded".into())
    }

    /// Wait for the latest spend event.
    pub(super) async fn spend(&self) -> Result<SpendEventRecord, BoxError> {
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let notified = self.store.spend_notify.notified();
                let last_event = self.store.state.read().await.spend_events.last().cloned();
                if let Some(event) = last_event {
                    return event;
                }
                notified.await;
            }
        })
        .await
        .map_err(|_| "no spend event was recorded".into())
    }

    pub(super) async fn alias(&self, alias: &str, model: &str) -> Result<(), GatewayError> {
        self.alias_to(alias, Provider::Openai, model).await
    }

    pub(super) async fn alias_to(
        &self,
        alias: &str,
        provider: Provider,
        model: &str,
    ) -> Result<(), GatewayError> {
        self.store
            .upsert_alias(ModelAlias {
                alias: alias.to_owned(),
                target_provider: provider.into(),
                target_model: model.to_owned(),
                fallback_provider: None,
                fallback_model: None,
                fallback_chain: Vec::new(),
                retry_on_statuses: Vec::new(),
                enabled: true,
                updated_at: Utc::now(),
            })
            .await?;
        Ok(())
    }

    pub(super) async fn alias_with_fallbacks(
        &self,
        alias: &str,
        targets: &[(Provider, &str)],
    ) -> Result<(), BoxError> {
        let ((provider, model), fallbacks) = targets.split_first().ok_or("no target")?;
        self.store
            .upsert_alias(ModelAlias {
                alias: alias.to_owned(),
                target_provider: (*provider).into(),
                target_model: (*model).to_owned(),
                fallback_provider: None,
                fallback_model: None,
                fallback_chain: fallbacks
                    .iter()
                    .map(|(provider, model)| FallbackTarget {
                        provider: (*provider).into(),
                        model: (*model).to_owned(),
                    })
                    .collect(),
                retry_on_statuses: default_retry_statuses(),
                enabled: true,
                updated_at: Utc::now(),
            })
            .await?;
        Ok(())
    }

    /// `provider: outcome (reason)` for each fallback considered.
    pub(super) async fn fallback_attempts(&self) -> Vec<String> {
        let attempts = self.telemetry.fallbacks.lock().await;
        attempts
            .iter()
            .map(|attempt| {
                format!(
                    "{}: {} ({})",
                    attempt.to.as_str(),
                    attempt.outcome.as_str(),
                    attempt.reason.as_str()
                )
            })
            .collect()
    }

    pub(super) async fn spend_event_count(&self) -> usize {
        self.store.state.read().await.spend_events.len()
    }

    pub(super) async fn kill_model(&self, model: &str) -> Result<(), GatewayError> {
        self.store
            .upsert_kill_switch(
                KillSwitchScope::Model,
                model.to_owned(),
                "test".to_owned(),
                true,
            )
            .await?;
        Ok(())
    }

    pub(super) async fn set_daily_budget(&self, limit_usd: f64) -> Result<(), GatewayError> {
        self.store
            .upsert_budget(self.key_id, BudgetPeriod::Daily, None, limit_usd)
            .await?;
        Ok(())
    }

    pub(super) async fn set_shared_budget(
        &self,
        provider: Option<Provider>,
        soft_limit_usd: f64,
        hard_limit_usd: f64,
    ) -> Result<(), GatewayError> {
        self.store
            .upsert_shared_budget(
                provider,
                BudgetPeriod::Daily,
                Some(soft_limit_usd),
                hard_limit_usd,
            )
            .await?;
        Ok(())
    }

    pub(super) async fn set_tokens_per_minute(&self, limit: i32) {
        if let Some(key) = self
            .store
            .state
            .write()
            .await
            .virtual_keys
            .get_mut(&self.key_id)
        {
            key.tpm_limit = Some(limit);
        }
    }

    pub(super) async fn set_workload(&self, workload: &str) {
        if let Some(key) = self
            .store
            .state
            .write()
            .await
            .virtual_keys
            .get_mut(&self.key_id)
        {
            key.workload = workload.to_owned();
        }
    }

    pub(super) async fn rejection_reasons(&self) -> Vec<&'static str> {
        let rejections = self.telemetry.rejections.lock().await;
        rejections
            .iter()
            .map(|(_, _, reason)| reason.as_str())
            .collect()
    }
}

/// A request whose JSON has more values than the gateway parses.
pub(super) fn too_many_values(model: &str) -> Vec<u8> {
    let objects = r#"{"":0},"#.repeat(100_000);
    format!(r#"{{"model":"{model}","messages":[{objects}0]}}"#).into_bytes()
}

async fn serve(app: Router) -> Result<std::net::SocketAddr, BoxError> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(addr)
}
