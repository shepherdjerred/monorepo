use super::*;
use crate::ClientState;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::Arc,
    thread,
};

fn sample() -> ProviderUsage {
    ProviderUsage {
        provider_id: "fixture".into(),
        observed_at: Some(42),
        status: UsageStatus::Current,
        message: None,
        windows: vec![UsageWindow {
            id: "short".into(),
            label: "5 hours".into(),
            used_percent: Some(18.0),
            resets_at: Some(512),
            ..Default::default()
        }],
    }
}
fn selected() -> ChatSummary {
    ChatSummary {
        id: ChatId("qa".into()),
        title: "QA".into(),
        project_id: "fixture".into(),
        provider_id: "fixture".into(),
        status: TurnStatus::Idle,
    }
}
#[test]
fn late_usage_cannot_cross_hosts_or_providers_and_failed_refresh_retains_the_observation() {
    let paired = HostIdentity::Paired {
        url: "https://paired.invalid".into(),
        certificate_sha256: "2".repeat(64),
    };
    let local = HostIdentity::Local {
        certificate_sha256: "1".repeat(64),
    };
    let (tx, rx) = mpsc::channel();
    let mut ui = ClientState {
        selected: Some(selected()),
        online: true,
        host_identity: Some(paired.clone()),
        ..Default::default()
    };
    let refresh = Intent::RefreshUsage {
        host: paired.clone(),
        provider_id: "fixture".into(),
        force: true,
    };
    ui.dispatch(&tx, refresh.clone());
    ui.dispatch(&tx, refresh);
    assert!(ui.usage_loading && !ui.busy);
    assert_eq!(rx.try_iter().count(), 1);
    let update = |host, result| Update::Usage {
        host,
        provider_id: "fixture".into(),
        result,
    };
    ui.apply(update(local.clone(), Ok(sample())));
    assert!(ui.usage_loading && ui.usage.is_none());
    ui.apply(update(paired.clone(), Ok(sample())));
    ui.apply(update(paired.clone(), Err("Observer unavailable".into())));
    let last = ui.usage.as_ref().expect("previous observation");
    assert_eq!(last.status, UsageStatus::Stale);
    assert_eq!(last.observed_at, Some(42));
    assert_eq!(last.windows[0].used_percent, Some(18.0));
    let mut another = selected();
    another.provider_id = "other".into();
    ui.apply(Update::Open(another));
    ui.apply(update(paired.clone(), Ok(sample())));
    assert!(ui.usage.is_none());
    ui.apply(Update::Connecting {
        index: Some(0),
        local: true,
    });
    ui.apply(Update::HostIdentity(local));
    ui.apply(Update::Open(selected()));
    ui.apply(update(paired, Ok(sample())));
    assert!(ui.usage.is_none());
}

#[test]
fn refresh_queries_only_the_authenticated_selected_remote_and_does_not_wait_on_chat_thread() {
    let test_profile = tempfile::tempdir().expect("fixture profile");
    let paired_listener = TcpListener::bind("127.0.0.1:0").expect("paired host");
    let local_listener = TcpListener::bind("127.0.0.1:0").expect("local host");
    let certificate =
        rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("test certificate");
    use sha2::{Digest, Sha256};
    let pin = hex::encode(Sha256::digest(certificate.cert.der()));
    let connection = |listener: &TcpListener, name: &str| {
        let url = format!(
            "https://{}",
            listener.local_addr().expect("listener address")
        );
        Connection::paired(
            name.into(),
            Address::new(&url, &pin).expect("pinned origin"),
            format!("{name}-fixture"),
        )
    };
    let mut local = connection(&local_listener, "local");
    local.local = true;
    let paired = connection(&paired_listener, "paired");
    let identity = paired.identity();
    let (arrived, pending) = mpsc::channel();
    let (release, allowed) = mpsc::channel();
    let server = thread::spawn(move || {
        let config = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("TLS")
        .with_no_client_auth()
        .with_single_cert(
            vec![certificate.cert.der().clone()],
            rustls::pki_types::PrivatePkcs8KeyDer::from(certificate.signing_key.serialize_der())
                .into(),
        )
        .expect("TLS identity");
        let session = rustls::ServerConnection::new(Arc::new(config)).expect("TLS session");
        let socket = paired_listener.accept().expect("remote request").0;
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("bounded fixture");
        let mut tls = rustls::StreamOwned::new(session, socket);
        let mut reader = BufReader::new(&mut tls);
        let mut line = String::new();
        reader.read_line(&mut line).expect("request");
        assert_eq!(line.trim(), "GET /v1/usage/fixture?refresh=true HTTP/1.1");
        let mut authorized = false;
        loop {
            line.clear();
            assert!(reader.read_line(&mut line).expect("header") > 0);
            if line == "\r\n" {
                break;
            }
            authorized |= line
                .trim()
                .eq_ignore_ascii_case("authorization: Bearer paired-fixture");
        }
        assert!(authorized);
        arrived.send(()).expect("notify fixture");
        allowed
            .recv_timeout(Duration::from_secs(5))
            .expect("release request");
        let body = serde_json::to_string(&sample()).expect("fixture response");
        write!(tls,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).expect("response");
        tls.flush().expect("flush TLS");
    });
    let (tx, rx) = mpsc::channel();
    let mut worker = Worker {
        usage: Default::default(),
        attention: Default::default(),
        tx,
        session: Some(Session {
            api: paired.api().expect("paired session"),
            index: 1,
            selected: None,
            query: Default::default(),
            visible_pages: 1,
        }),
        hosts: vec![local, paired],
        retry: None,
        profile: ClientProfile::isolated(test_profile.path()).expect("profile"),
        restore: None,
        last_index: Some(1),
    };
    worker
        .handle(Intent::RefreshUsage {
            host: identity.clone(),
            provider_id: "fixture".into(),
            force: true,
        })
        .expect("begin usage refresh");
    pending
        .recv_timeout(Duration::from_secs(5))
        .expect("remote received request while worker remains available");
    release.send(()).expect("complete request");
    let Update::Usage { host, result, .. } = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("remote receipt")
    else {
        panic!("unexpected update")
    };
    assert_eq!(host, identity);
    assert_eq!(result.expect("remote usage"), sample());
    local_listener
        .set_nonblocking(true)
        .expect("inspect local listener");
    assert_eq!(
        local_listener
            .accept()
            .expect_err("local host unused")
            .kind(),
        std::io::ErrorKind::WouldBlock
    );
    server.join().expect("remote fixture");
}
