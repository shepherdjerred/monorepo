use crate::{
    api::Host,
    error::HostError,
    identity::private_json,
    store::{
        Store,
        mail::{self, Peer, Stored},
        random_id,
    },
};
use agent_chat_protocol::{
    Action, AgentMessage, AgentSend, ChatCommand, ChatId, CommandId, ErrorResponse, LinkedHost,
    MessageStatus,
};
use reqwest::{Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

pub(crate) fn host_id(pin: &str) -> String {
    format!("h-{}", &pin[..24])
}
pub(crate) fn secret() -> String {
    format!("{}{}", random_id(), random_id())
}
pub(crate) fn mailbox(state: &Path, db: &Store, chat: &ChatId) -> Result<PathBuf, HostError> {
    db.mailbox(state, chat)
}
pub(crate) fn address(value: &str) -> Result<(&str, &str), HostError> {
    let (host, chat) = value
        .split_once('/')
        .ok_or_else(|| HostError::invalid("expected a host/chat address"))?;
    let valid_id = host.strip_prefix("h-").is_some_and(|s| {
        s.len() == 24
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    });
    if !valid_id
        || uuid::Uuid::parse_str(chat).is_err()
        || !uuid::Uuid::parse_str(chat).is_ok_and(|id| id.to_string() == chat)
    {
        return Err(HostError::invalid("invalid host/chat address"));
    }
    Ok((host, chat))
}
pub(crate) fn validate(s: &AgentSend) -> Result<(), HostError> {
    address(&s.to)?;
    if s.key.is_empty()
        || s.key.len() > 200
        || s.key.chars().any(char::is_control)
        || s.text.trim().is_empty()
        || s.text.len() > 65_536
    {
        return Err(HostError::invalid(
            "provide a key of up to 200 bytes and a nonempty message of up to 64 KiB",
        ));
    }
    if s.steer != s.expected_turn.is_some()
        || s.expected_turn
            .as_deref()
            .is_some_and(|s| s.is_empty() || s.len() > 256)
    {
        return Err(HostError::invalid(
            "steering requires an observed provider turn",
        ));
    }
    Ok(())
}

pub(crate) fn origin(value: &str) -> Result<String, HostError> {
    let url = Url::parse(value).map_err(|_| HostError::invalid("invalid peer HTTPS origin"))?;
    if url.scheme() != "https"
        || url.host().is_none()
        || url.username() != ""
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(HostError::invalid(
            "enter an HTTPS origin with no credentials, path or query",
        ));
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub(crate) fn normalize_pin(pin: &str) -> Result<String, HostError> {
    let pin = pin.trim().replace(':', "").to_ascii_lowercase();
    if pin.len() != 64 || !pin.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(HostError::invalid("invalid certificate fingerprint"));
    }
    Ok(pin)
}
pub(crate) fn http(pin: &str) -> Result<Client, HostError> {
    let tls = agent_chat_client::pinned_tls(pin).map_err(HostError::invalid)?;
    Client::builder()
        .tls_backend_preconfigured(tls)
        .no_proxy()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(anyhow::Error::from)
        .map_err(Into::into)
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Envelope {
    pub(crate) id: String,
    pub(crate) from: String,
    pub(crate) request: AgentSend,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Enrollment {
    pub(crate) host: LinkedHost,
    pub(crate) code: String,
    pub(crate) inbound: String,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Enrolled {
    pub(crate) host: LinkedHost,
    pub(crate) inbound: String,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Challenge {
    pub(crate) host_id: String,
    pub(crate) nonce: String,
}

pub(crate) async fn decode<T: DeserializeOwned>(
    response: reqwest::Response,
) -> Result<T, HostError> {
    let status = response.status();
    if !status.is_success() {
        let error = read_response::<ErrorResponse>(response)
            .await
            .ok()
            .map_or_else(|| "peer refused the request".to_owned(), |e| e.message);
        return Err(match status {
            StatusCode::UNAUTHORIZED => HostError::unauthorized(),
            StatusCode::BAD_REQUEST => HostError::invalid(error),
            StatusCode::NOT_FOUND => HostError::not_found(error),
            StatusCode::CONFLICT => HostError::conflict(error),
            _ => HostError::unavailable(error),
        });
    }
    read_response(response).await
}
async fn read_response<T: DeserializeOwned>(
    mut response: reqwest::Response,
) -> Result<T, HostError> {
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| HostError::unavailable("peer response interrupted"))?
    {
        if data.len() + chunk.len() > 8 * 1024 * 1024 {
            return Err(HostError::unavailable(
                "peer response exceeds the size limit",
            ));
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data)
        .map_err(|_| HostError::unavailable("peer sent an invalid response"))
}
pub(crate) fn request(
    peer: &Peer,
    method: Method,
    path: &str,
) -> Result<reqwest::RequestBuilder, HostError> {
    Ok(http(&peer.info.certificate_sha256)?
        .request(method, format!("{}{path}", peer.info.url))
        .bearer_auth(&peer.token))
}
pub(crate) fn offline(_: reqwest::Error) -> HostError {
    HostError::unavailable("could not reach the pinned peer")
}

pub(crate) async fn local(host: &Host, stored: Stored) -> Result<AgentMessage, HostError> {
    let id = &stored.message.id;
    if stored.message.status != MessageStatus::Outbox {
        return Ok(stored.message);
    }
    let (_, chat) = address(&stored.message.to)?;
    let chat = ChatId(chat.to_owned());
    let result = async {
        if host.store.archived(&chat)? {
            return Err(HostError::conflict("target chat is archived"));
        }
        #[cfg(any(target_os = "macos", windows))]
        host.sessions
            .verify_mail_worker(&chat, stored.message.steer)
            .await?;
        let (message, fresh) = host.store.accept_mail(&chat, id)?;
        #[cfg(any(target_os = "macos", windows))]
        if fresh && !message.steer {
            host.sessions.wake_mail(&chat).await;
        }
        if fresh && message.steer {
            let cmd = ChatCommand {
                id: CommandId(format!("{}{id}", mail::STEER)),
                action: Action::Steer {
                    turn_id: stored.expected.context("missing stored turn")?,
                    parts: mail::input(std::slice::from_ref(&message))?,
                },
            };
            if let Err(error) = host.sessions.dispatch(chat, cmd).await {
                let status = if error.status.is_client_error() {
                    MessageStatus::Rejected
                } else {
                    MessageStatus::Unconfirmed
                };
                return host.store.update_mail(id, status, Some(&error.to_string()));
            }
            return Ok(host.store.message(id)?.message);
        }
        Ok(message)
    }
    .await;
    match result {
        Ok(message) => Ok(message),
        Err(error) => host.store.reject_admission(id, &error.to_string()),
    }
}

use anyhow::Context;
pub(crate) async fn transmit(
    host: &Host,
    target: &Peer,
    stored: &Stored,
    submit: bool,
) -> Result<AgentMessage, HostError> {
    let m = &stored.message;
    let req = if submit {
        host.store.attempt(target, &m.id)?;
        let envelope = Envelope {
            id: m.id.clone(),
            from: m.from.clone(),
            request: AgentSend {
                key: m.key.clone(),
                to: m.to.clone(),
                text: m.text.clone(),
                steer: m.steer,
                expected_turn: stored.expected.clone(),
            },
        };
        request(target, Method::POST, "/v1/messaging/deliver")?.json(&envelope)
    } else {
        request(
            target,
            Method::GET,
            &format!("/v1/messaging/receipts/{}", m.id),
        )?
    };
    let response = match req.send().await {
        Ok(r) => r,
        Err(e) if submit && m.steer => {
            let (status, detail) = if e.is_connect() {
                (MessageStatus::Rejected, "Peer was offline before steering")
            } else {
                (
                    MessageStatus::Unconfirmed,
                    "Peer did not acknowledge steering; it will not be sent again",
                )
            };
            return host.store.update_mail(&m.id, status, Some(detail));
        }
        Err(e) => return Err(offline(e)),
    };
    if submit && response.status().is_client_error() {
        let err = decode::<AgentMessage>(response)
            .await
            .err()
            .context("expected peer rejection")?;
        return host
            .store
            .update_mail(&m.id, MessageStatus::Rejected, Some(&err.to_string()));
    }
    let remote: AgentMessage = decode(response).await?;
    if remote.id != m.id
        || remote.from != m.from
        || remote.to != m.to
        || remote.text != m.text
        || remote.key != m.key
        || remote.steer != m.steer
    {
        return Err(HostError::conflict(
            "peer receipt does not match the submitted message",
        ));
    }
    host.store
        .update_mail(&m.id, remote.status, remote.detail.as_deref())
}

pub(crate) async fn revoke(host: &Host, peer: &Peer) -> Result<(), HostError> {
    let response = request(peer, Method::DELETE, "/v1/messaging/unlink")?
        .timeout(Duration::from_secs(2))
        .send()
        .await;
    let ended =
        response.is_ok_and(|r| r.status().is_success() || r.status() == StatusCode::UNAUTHORIZED);
    host.store.revoke_result(&peer.token, ended)
}
pub(crate) fn start(host: &Arc<Host>, url: &str) -> Result<(), HostError> {
    private_json(
        &host.state_dir.join("mail-endpoint.json"),
        &serde_json::json!({"url":url,"certificate_sha256":host.fingerprint}),
    )?;
    let id = host_id(&host.fingerprint);
    host.store.interrupted_submissions(&id)?;
    let weak = Arc::downgrade(host);
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(180));
        let mut active = std::collections::HashMap::<String, tokio::task::JoinHandle<()>>::new();
        loop {
            tick.tick().await;
            let Some(host) = weak.upgrade() else { break };
            active.retain(|_, task| !task.is_finished());
            if let Ok(peers) = host.store.revocations() {
                for peer in peers {
                    active
                        .entry(format!("revoke:{}", crate::store::digest(&peer.token)))
                        .or_insert_with(|| {
                            let host = host.clone();
                            tokio::spawn(async move {
                                let _ = revoke(&host, &peer).await;
                            })
                        });
                }
            }
            if let Ok(pending) = host.store.local_outbox(&id) {
                let mut recipients = std::collections::BTreeMap::<String, Vec<Stored>>::new();
                for message in pending {
                    recipients
                        .entry(message.message.to.clone())
                        .or_default()
                        .push(message);
                }
                for (recipient, items) in recipients {
                    let own = id.clone();
                    active
                        .entry(format!("admit:{recipient}"))
                        .or_insert_with(|| {
                            let host = host.clone();
                            tokio::spawn(async move {
                                for stored in items {
                                    let authorized =
                                        address(&stored.message.from).is_ok_and(|(source, _)| {
                                            source == own || host.store.peer(source).is_ok()
                                        });
                                    if authorized {
                                        let _ = local(&host, stored).await;
                                    } else {
                                        let _ = host.store.reject_admission(
                                            &stored.message.id,
                                            "Source is no longer directly linked",
                                        );
                                    }
                                }
                            })
                        });
                }
            }
            #[cfg(not(any(target_os = "macos", windows)))]
            if let Ok(chats) = host.store.ready_mail(None) {
                for chat in chats {
                    active.entry(format!("local:{chat}")).or_insert_with(|| {
                        let sessions = host.sessions.clone();
                        tokio::spawn(async move { sessions.advance_mail(chat).await })
                    });
                }
            }
            let Ok(messages) = host.store.deliveries(&id) else {
                continue;
            };
            // Drive each peer in acceptance order. An offline peer has its own
            // task and retry delay, independent of other linked hosts.
            let mut grouped = std::collections::BTreeMap::<String, Vec<Stored>>::new();
            for stored in messages {
                if let Ok((dest, _)) = address(&stored.message.to) {
                    grouped.entry(dest.to_owned()).or_default().push(stored);
                }
            }
            for (dest, items) in grouped {
                if active.contains_key(&dest) {
                    continue;
                }
                let Ok(peer) = host.store.peer(&dest) else {
                    continue;
                };
                let inner = host.clone();
                active.insert(
                    dest,
                    tokio::spawn(async move {
                        for s in items {
                            // A steer may be admitted once, by its caller. Background
                            // work can only read its receipt, including after restart.
                            let submit =
                                s.message.status == MessageStatus::Outbox && !s.message.steer;
                            if s.message.steer && s.message.status == MessageStatus::Outbox {
                                continue;
                            }
                            if transmit(&inner, &peer, &s, submit).await.is_err() {
                                let _ = inner.store.retry_later(&s.message.id);
                                break;
                            }
                        }
                    }),
                );
            }
        }
    });
    Ok(())
}
