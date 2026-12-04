use agent_chat_client::{ClientProfile, HostIdentity, ReadingPosition, Update};
use agent_chat_protocol::*;
use axum::{
    Json, Router,
    extract::{Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};
use std::{
    net::TcpListener,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

#[derive(Default)]
struct Coordinator {
    prepared: AtomicUsize,
    upgrades: AtomicUsize,
    draft_writes: AtomicUsize,
    commands: AtomicUsize,
}

async fn route(State(state): State<Arc<Coordinator>>, request: Request) -> Response {
    if request
        .headers()
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        != Some("Bearer local-test-device")
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let chat = ChatSummary {
        id: ChatId("restore".into()),
        project_id: "project".into(),
        provider_id: "fixture".into(),
        title: "Review worker upgrade".into(),
        status: TurnStatus::Idle,
    };
    match (request.method(), request.uri().path()) {
        (&Method::GET, "/v1/hosts/current") => Json(HostInfo {
            name: "Fixture Mac".into(),
            scratch_chats: false,
            projects: vec![ProjectInfo {
                id: "project".into(),
                name: "Agent Chat".into(),
            }],
            providers: vec![ProviderInfo {
                id: "fixture".into(),
                name: "Test provider".into(),
                available: true,
                models: vec![],
                modes: vec![],
            }],
        })
        .into_response(),
        (&Method::GET, "/v1/history") => Json(vec![HistoryEntry {
            chat,
            pinned: false,
            archived: false,
            unread: false,
            updated_at: 0,
            snippet: String::new(),
            sequence: 72,
        }])
        .into_response(),
        (&Method::GET, "/v1/chats/restore") => Json(chat).into_response(),
        (&Method::GET, "/v1/chats/restore/draft") => Json(Draft {
            text: "Earlier host draft".into(),
            parts: vec![],
        })
        .into_response(),
        // Simulate a lost draft acknowledgement. Recovery must not resend the prompt or overwrite the host draft.
        (&Method::PUT, "/v1/chats/restore/draft") => {
            state.draft_writes.fetch_add(1, Ordering::SeqCst);
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
        (&Method::POST, "/v1/chats/restore/commands") => {
            state.commands.fetch_add(1, Ordering::SeqCst);
            StatusCode::BAD_REQUEST.into_response()
        }
        (&Method::POST, "/v1/chats/restore/prepare") => {
            state.prepared.fetch_add(1, Ordering::SeqCst);
            StatusCode::NO_CONTENT.into_response()
        }
        (&Method::PUT, "/v1/chats/restore/read") => StatusCode::NO_CONTENT.into_response(),
        (&Method::GET, "/v1/chats/restore/events") => {
            let after = request
                .uri()
                .query()
                .unwrap_or("")
                .split('&')
                .find_map(|s| s.strip_prefix("after="))
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            if after >= 72 {
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            let records = (after + 1..=72)
                .map(|sequence| RecordedEvent {
                    sequence,
                    event: ChatEvent::Notice {
                        resolved_recovery: None,
                        text: format!(
                            "Review item {sequence}. {}",
                            ["The coordinator has published its new release. The worker remains attached to the running session until the user chooses to upgrade.",
                             "The client reconnects to the same chat and checks for unfinished work. Incoming events continue from the last confirmed sequence.",
                             "The worker is idle. An explicit upgrade compares the current build before it starts the replacement process."].get((sequence%3) as usize).expect("review checkpoint")
                        ),
                    },
                })
                .collect::<Vec<_>>();
            Json(records).into_response()
        }
        (_, path @ ("/v1/chats/restore/worker" | "/v1/chats/restore/worker/upgrade")) => {
            if path.ends_with("/upgrade") {
                if request.method() != Method::POST {
                    return StatusCode::METHOD_NOT_ALLOWED.into_response();
                }
                let body = axum::body::to_bytes(request.into_body(), 4096)
                    .await
                    .expect("upgrade body");
                assert_eq!(
                    serde_json::from_slice::<UpgradeWorker>(&body)
                        .expect("typed upgrade")
                        .expected_build,
                    "42"
                );
                state.upgrades.fetch_add(1, Ordering::SeqCst);
            }
            let upgraded = state.upgrades.load(Ordering::SeqCst) > 0;
            Json(WorkerStatus {
                chat_id: chat.id,
                coordinator_build: "43".into(),
                worker_build: Some(if upgraded { "43" } else { "42" }.into()),
                available_build: "43".into(),
                running: true,
                upgrade_available: !upgraded,
                can_upgrade: !upgraded,
                targeted_stop: upgraded,
            })
            .into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
pub(super) fn run(output: Option<&Path>) {
    let root = tempfile::tempdir().expect("isolated client profile");
    let profile = ClientProfile::isolated(root.path()).expect("profile");
    let dir = root.path().join("host");
    std::fs::create_dir(&dir).expect("fixture directory");
    let generated = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("test TLS");
    let pin = hex::encode(Sha256::digest(generated.cert.der().as_ref()));
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("fixture socket");
    let port = listener.local_addr().expect("address").port();
    std::fs::write(dir.join("connection.json"),serde_json::to_vec(&serde_json::json!({"url":format!("https://127.0.0.1:{port}"),"certificate_sha256":pin,"token":"local-test-device"})).expect("discovery")).expect("write discovery");
    let _ = rustls::crypto::ring::default_provider().install_default();
    let runtime = tokio::runtime::Runtime::new().expect("test runtime");
    let state = Arc::new(Coordinator::default());
    let server = state.clone();
    runtime.spawn(async move {
        let tls = axum_server::tls_rustls::RustlsConfig::from_der(
            vec![generated.cert.der().to_vec()],
            generated.signing_key.serialize_der(),
        )
        .await
        .expect("TLS configuration");
        let app = Router::new().fallback(route).with_state(server);
        axum_server::from_tcp_rustls(listener, tls)
            .expect("fixture server")
            .serve(app.into_make_service())
            .await
            .expect("HTTPS");
    });
    let mut original_writes = 0;
    for phase in ["save", "restore"] {
        let mut child =
            std::process::Command::new(std::env::current_exe().expect("test executable"));
        child.arg("--child").arg(phase).arg(root.path());
        if let Some(output) = output {
            child.arg(output);
        }
        assert!(
            child.status().expect("native process").success(),
            "AppKit {phase} process"
        );
        let writes = state.draft_writes.load(Ordering::SeqCst);
        if phase == "save" {
            original_writes = writes;
        } else {
            assert_eq!(writes, original_writes, "relaunch overwrote the host draft");
        }
        let saved = profile
            .saved_window()
            .expect("read checkpoint")
            .expect("window");
        assert_eq!(saved.chat.as_ref().map(|c| c.0.as_str()), Some("restore"));
        assert!(matches!(
            saved.reading,
            ReadingPosition::Event {
                sequence: 15..=58,
                ..
            }
        ));
        assert!(
            saved
                .unsaved
                .as_ref()
                .is_some_and(|d| d.text == "Keep this local draft across the update.")
        );
    }
    assert_eq!(
        state.prepared.load(Ordering::SeqCst),
        1,
        "relaunch must only attach to the original worker"
    );
    assert_eq!(
        state.upgrades.load(Ordering::SeqCst),
        1,
        "the explicit upgrade action is sent exactly once"
    );
    assert_eq!(
        state.commands.load(Ordering::SeqCst),
        0,
        "relaunch never sends the recovered draft"
    );
    let original = profile
        .saved_window()
        .expect("restore state")
        .expect("selected window");
    let stale = agent_chat_client::SavedWindow {
        chat: Some(ChatId("deleted".into())),
        ..original.clone()
    };
    profile
        .save_window(&stale)
        .expect("deleted chat checkpoint");
    verify_unavailable(
        &profile,
        "previously selected conversation was deleted",
        true,
    );
    let wrong = agent_chat_client::SavedWindow {
        host: HostIdentity::Local {
            certificate_sha256: "0".repeat(64),
        },
        ..original
    };
    profile
        .save_window(&wrong)
        .expect("changed host checkpoint");
    verify_unavailable(&profile, "saved host is unavailable", false);
}
fn verify_unavailable(profile: &ClientProfile, expected: &str, connected: bool) {
    let (_tx, rx) = agent_chat_client::start_with_profile(profile.clone());
    let mut did_connect = false;
    let deadline = std::time::Instant::now() + Duration::from_secs(8);
    loop {
        match rx
            .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
            .expect("stale restore outcome")
        {
            Update::Connected { .. } => did_connect = true,
            Update::Open(_) | Update::Draft { .. } | Update::Restore { .. } => {
                panic!("a stale checkpoint was restored")
            }
            Update::Error(reason) if reason.contains(expected) => break,
            _ => {}
        }
    }
    assert_eq!(
        did_connect, connected,
        "select only the original host identity"
    );
}
