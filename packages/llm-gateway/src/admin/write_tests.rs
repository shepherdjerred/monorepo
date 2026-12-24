use super::tests::{test_admin_config, test_catalog};
use super::*;
use crate::db::MemoryStore;
use axum::body::Body;
use serde_json::Value;
use tower::ServiceExt;

pub(super) type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

pub(super) struct Admin {
    app: Router,
    pub(super) store: Arc<MemoryStore>,
}

impl Admin {
    pub(super) fn new() -> TestResult<Self> {
        let store = Arc::new(MemoryStore::new());
        let state = AdminState::new(
            Arc::new(test_admin_config()),
            store.clone(),
            store.clone(),
            test_catalog()?,
        );
        Ok(Self {
            app: router(Arc::new(state)),
            store,
        })
    }

    /// For a state with stores of its own; `store` stays empty.
    #[cfg(feature = "postgres-tests")]
    pub(super) fn over(state: AdminState) -> Self {
        Self {
            app: router(Arc::new(state)),
            store: Arc::new(MemoryStore::new()),
        }
    }

    pub(super) async fn send(
        &self,
        method: &str,
        path: &str,
        body: Value,
    ) -> TestResult<(u16, Value)> {
        let (status, _, body) = self.exchange(method, path, body).await?;
        Ok((status, body))
    }

    pub(super) async fn exchange(
        &self,
        method: &str,
        path: &str,
        body: Value,
    ) -> TestResult<(u16, http::HeaderMap, Value)> {
        let uri = format!("/admin/v1{path}");
        self.request(method, &uri, "super-secret-admin", body).await
    }

    pub(super) async fn request(
        &self,
        method: &str,
        uri: &str,
        token: &str,
        body: Value,
    ) -> TestResult<(u16, http::HeaderMap, Value)> {
        let request = axum::http::Request::builder()
            .method(method)
            .uri(uri)
            .header("authorization", format!("Bearer {token}"))
            .header(CONTENT_TYPE, "application/json")
            .body(if body.is_null() {
                Body::empty()
            } else {
                Body::from(body.to_string())
            })?;
        let response = self.app.clone().oneshot(request).await?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 20).await?;
        Ok((
            status,
            headers,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        ))
    }

    async fn authenticates(&self, secret: &Value) -> TestResult<bool> {
        let mut headers = http::HeaderMap::new();
        headers.insert("x-api-key", secret.as_str().unwrap_or_default().parse()?);
        let outcome = auth::authenticate_virtual_key(self.store.as_ref(), &headers).await;
        Ok(outcome.is_ok())
    }
}

#[tokio::test]
async fn keys_are_edited_rotated_and_deleted_without_exposing_hashes() -> TestResult {
    let admin = Admin::new()?;
    let new_key = json!({
        "name": "svc", "workload": "w", "owner": "o", "description": "first",
        "allowed_providers": ["openai"], "allowed_models": [], "rpm_limit": 5, "tpm_limit": 9
    });
    let (status, created) = admin.send("POST", "/keys", new_key.clone()).await?;
    assert_eq!(status, 201);
    let path = format!(
        "/keys/{}",
        created["key"]["id"].as_str().unwrap_or_default()
    );

    let (status, patched) = admin
        .send("PATCH", &path, json!({"rpm_limit": null, "tags": ["a"]}))
        .await?;
    assert_eq!(status, 200);
    assert_eq!(patched["rpm_limit"], Value::Null);
    assert_eq!(patched["tpm_limit"], 9);
    assert_eq!(patched["description"], "first");
    for (refused, expected) in [
        (json!({"allowed_providers": ["opnai"]}), 400),
        (json!({"tpm_limit": -1}), 400),
        (json!({"rpm_limt": 5}), 422),
    ] {
        let (status, _) = admin.send("PATCH", &path, refused.clone()).await?;
        assert_eq!(status, expected, "{refused}");
    }

    let rotate = format!("{path}/rotate");
    let (_, second) = admin
        .send("POST", &rotate, json!({"grace_seconds": 60}))
        .await?;
    assert!(admin.authenticates(&created["plaintext_key"]).await?);
    assert!(admin.authenticates(&second["plaintext_key"]).await?);
    // Rotating with a grace period again ends the first secret and keeps the second.
    let (_, newer) = admin
        .send("POST", &rotate, json!({"grace_seconds": 60}))
        .await?;
    assert!(!admin.authenticates(&created["plaintext_key"]).await?);
    assert!(admin.authenticates(&second["plaintext_key"]).await?);
    let (_, third) = admin.send("POST", &rotate, Value::Null).await?;
    assert!(!admin.authenticates(&newer["plaintext_key"]).await?);
    assert!(!admin.authenticates(&second["plaintext_key"]).await?);
    assert!(admin.authenticates(&third["plaintext_key"]).await?);
    let (status, _) = admin
        .send("POST", &rotate, json!({"grace_seconds": 604_801}))
        .await?;
    assert_eq!(status, 400);

    let (_, keys) = admin.send("GET", "/keys", Value::Null).await?;
    assert_eq!(keys[0]["spend_24h_usd"], 0.0);
    assert!(keys[0]["last_used_at"].is_string());
    for body in [&created, &patched, &second, &keys] {
        assert!(!body.to_string().contains("key_hash"), "{body}");
    }

    let (status, _) = admin.send("DELETE", &path, Value::Null).await?;
    assert_eq!(status, 200);
    assert!(!admin.authenticates(&third["plaintext_key"]).await?);
    let (status, _) = admin.send("DELETE", &path, Value::Null).await?;
    assert_eq!(status, 404);
    Ok(())
}

#[tokio::test]
async fn budgets_report_their_standing_and_can_be_deleted() -> TestResult {
    let admin = Admin::new()?;
    let budget = json!({"provider": "openai", "period": "monthly", "soft_limit_usd": 1.0, "hard_limit_usd": 4.0});
    let (_, saved) = admin.send("PUT", "/shared-budgets", budget).await?;
    let event: crate::types::SpendEventRecord = serde_json::from_value(json!({
        "id": Uuid::new_v4(), "caller": "c", "host": "h", "billing_mode": "api",
        "provider": "openai", "model": "m", "usage": crate::types::NormalizedUsage::default(),
        "cost_usd": 3.0, "status_code": 200, "duration_ms": 1, "created_at": Utc::now()
    }))?;
    admin.store.record_spend(event).await?;
    let (_, budgets) = admin.send("GET", "/shared-budgets", Value::Null).await?;
    let budget = &budgets[0];
    assert_eq!(budget["spent_usd"], 3.0);
    assert_eq!(budget["remaining_usd"], 1.0);
    assert_eq!(budget["utilization_ratio"], 0.75);
    assert_eq!(budget["soft_exceeded"], true);
    assert!(
        budget["resets_at"]
            .as_str()
            .is_some_and(|at| at.contains("-01T00:00:00"))
    );

    let path = format!(
        "/shared-budgets/{}",
        saved["id"].as_str().unwrap_or_default()
    );
    assert_eq!(admin.send("DELETE", &path, Value::Null).await?.0, 200);
    assert_eq!(admin.send("DELETE", &path, Value::Null).await?.0, 404);

    let switch = json!({"scope": "provider", "target": "groq", "active": true});
    let (_, saved) = admin.send("POST", "/kill-switches", switch).await?;
    let path = format!(
        "/kill-switches/{}",
        saved["id"].as_str().unwrap_or_default()
    );
    assert_eq!(admin.send("DELETE", &path, Value::Null).await?.0, 200);
    let (_, left) = admin.send("GET", "/kill-switches", Value::Null).await?;
    assert_eq!(left, json!([]));
    Ok(())
}

#[tokio::test]
async fn only_subscription_hosts_can_be_passed_through() -> TestResult {
    let admin = Admin::new()?;
    let path = "/connect-passthrough";
    for body in [
        json!({"host": "example.com", "reason": "typo"}),
        json!({"host": "api2.cursor.sh", "reason": " "}),
    ] {
        assert_eq!(admin.send("PUT", path, body).await?.0, 400);
    }
    for reason in ["pinning", "wire format"] {
        let body = json!({"host": "API2.cursor.sh:443", "reason": reason});
        assert_eq!(admin.send("PUT", path, body).await?.0, 200);
    }
    let (_, hosts) = admin.send("GET", path, Value::Null).await?;
    assert_eq!(hosts.as_array().map(Vec::len), Some(1));
    assert_eq!(hosts[0]["host"], "api2.cursor.sh");
    assert_eq!(hosts[0]["reason"], "wire format");
    for status in [200, 404] {
        let path = format!("{path}/api2.cursor.sh");
        assert_eq!(admin.send("DELETE", &path, Value::Null).await?.0, status);
    }
    Ok(())
}
