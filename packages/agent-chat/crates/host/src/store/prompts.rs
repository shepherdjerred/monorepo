use super::*;
use agent_chat_protocol::{
    AttachmentRef, ControlAction, MAX_ATTACHMENT_BYTES, PromptPart, QueuedPrompt,
    SessionCapabilities,
};
use agent_chat_providers::Input;
use std::{fs, io::Write, path::Component};

pub(super) fn prompt_text(parts: &[PromptPart]) -> String {
    parts
        .iter()
        .map(PromptPart::label)
        .collect::<Vec<_>>()
        .join(" ")
}

fn asset_path(dir: &Path, id: &str, name: &str) -> PathBuf {
    // Only a verified extension enters a host path. A user-supplied Windows
    // device name or trailing dot can never become a filesystem component.
    let mut path = dir.join(id);
    if let Some(suffix) = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| s.len() <= 16 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        path.set_extension(suffix);
    }
    path
}

fn resource(directory: &Path, name: &str) -> ApiResult<PathBuf> {
    let relative = Path::new(name);
    if name.is_empty()
        || name.len() > 4096
        || name.chars().any(char::is_control)
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(HostError::invalid(
            "select a file within the chat workspace",
        ));
    }
    let base = directory
        .canonicalize()
        .map_err(|_| HostError::invalid("chat workspace is unavailable"))?;
    let path = base
        .join(relative)
        .canonicalize()
        .map_err(|_| HostError::invalid("workspace file does not exist"))?;
    if !path.starts_with(&base) || !path.is_file() {
        return Err(HostError::invalid(
            "file is outside the chat workspace or is not a regular file",
        ));
    }
    Ok(path)
}

fn metadata(db: &Connection, chat: &ChatId, id: &str) -> ApiResult<AttachmentRef> {
    db.query_row(
        "SELECT a.name,a.mime,length(b.content) FROM attachments a
         JOIN attachment_blobs b ON b.id=a.blob WHERE a.chat=?1 AND a.id=?2",
        params![chat.0, id],
        |r| {
            Ok(AttachmentRef {
                id: id.to_owned(),
                name: r.get(0)?,
                mime: r.get(1)?,
                size: u64::from(r.get::<_, u32>(2)?),
            })
        },
    )
    .optional()?
    .ok_or_else(|| HostError::not_found("unknown attachment in this chat"))
}

pub(super) fn capabilities(db: &Connection, chat: &ChatId) -> ApiResult<SessionCapabilities> {
    let raw: Option<String> = db.query_one(
        "SELECT session_caps FROM chats WHERE id=?1",
        [&chat.0],
        |r| r.get(0),
    )?;
    Ok(raw.map(decode).transpose()?.unwrap_or_default())
}

pub(super) fn compacting(db: &Connection, chat: &ChatId) -> ApiResult<bool> {
    Ok(db.query_one("SELECT EXISTS(SELECT 1 FROM operations WHERE chat=?1 AND json_extract(action,'$.control.type')='compact')",[&chat.0],|r|r.get(0))?)
}

fn accepts_mime(cap: &str, mime: &str) -> bool {
    cap == "*/*"
        || cap == mime
        || cap.strip_suffix("/*").is_some_and(|family| {
            mime.split_once('/')
                .is_some_and(|(first, _)| first == family)
        })
}

pub(super) fn validate_parts(
    db: &Connection,
    chat: &ChatId,
    parts: &[PromptPart],
    draft: bool,
) -> ApiResult<()> {
    if parts.len() > 64 || (!draft && !parts.iter().any(|p| !p.label().trim().is_empty())) {
        return Err(HostError::invalid(
            "provide a nonempty prompt with at most 64 parts",
        ));
    }
    let caps = capabilities(db, chat)?;
    let mut text_len = 0;
    for p in parts {
        match p {
            PromptPart::Text { text } => text_len += text.len(),
            PromptPart::Attachment { file } => {
                if metadata(db, chat, &file.id)? != *file {
                    return Err(HostError::invalid(
                        "attachment metadata does not match the uploaded file",
                    ));
                }
                if !draft && !caps.attachments.iter().any(|m| accepts_mime(m, &file.mime)) {
                    return Err(HostError::invalid(
                        "this session does not accept the attachment type",
                    ));
                }
            }
            PromptPart::Resource { path } => {
                let dir: String =
                    db.query_one("SELECT directory FROM chats WHERE id=?1", [&chat.0], |r| {
                        r.get(0)
                    })?;
                resource(Path::new(&dir), path)?;
            }
        }
    }
    if text_len > 256 * 1024 {
        return Err(HostError::invalid("prompt text is too long"));
    }
    Ok(())
}

fn valid_content(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        m if m.starts_with("text/") => std::str::from_utf8(bytes).is_ok(),
        _ => true,
    }
}

impl Store {
    pub(super) fn purge_materialized(&self, db: &Connection, chat: &ChatId) -> ApiResult<()> {
        let dir = self.assets.join(&chat.0);
        if !dir.exists() {
            return Ok(());
        }
        let mut stmt = db.prepare("SELECT id,name FROM attachments WHERE chat=?1")?;
        let mut rows = stmt.query([&chat.0])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let path = asset_path(&dir, &id, &name);
            match fs::remove_file(path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    return Err(anyhow::Error::new(e)
                        .context("removing cached attachment")
                        .into());
                }
            }
        }
        // An unexpected extra file is left intact for its owner.
        match fs::remove_dir(dir) {
            Ok(()) => Ok(()),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::DirectoryNotEmpty
                ) =>
            {
                Ok(())
            }
            Err(e) => Err(anyhow::Error::new(e)
                .context("removing attachment directory")
                .into()),
        }
    }
    pub(crate) fn next_queued(&self, chat: &ChatId) -> ApiResult<Option<Vec<PromptPart>>> {
        self.write(|db| {
            if read_chat(db, chat)?.status != TurnStatus::Idle
                || queue_paused(db, chat)?
                || compacting(db, chat)?
            {
                return Ok(None);
            }
            let mut queue = queue(db, chat)?;
            if queue.is_empty() {
                return Ok(None);
            }
            let entry = queue.remove(0);
            if entry.id.starts_with(super::mail::BATCH) {
                let Some(parts) = super::mail::seal(db, chat, &entry.id)? else {
                    return Ok(None);
                };
                append(
                    db,
                    chat,
                    &ChatEvent::QueueChanged {
                        queue,
                        paused: false,
                    },
                )?;
                append(
                    db,
                    chat,
                    &ChatEvent::TurnStarted {
                        turn_id: TurnId(random_id()),
                    },
                )?;
                return Ok(Some(parts));
            }
            let parts = entry.parts;
            if let Err(error) = validate_parts(db, chat, &parts, false) {
                append(
                    db,
                    chat,
                    &ChatEvent::ControlFailed {
                        reason: format!("Queued follow-up needs editing: {error}"),
                    },
                )?;
                return Ok(None);
            }
            append(
                db,
                chat,
                &ChatEvent::QueueChanged {
                    queue,
                    paused: false,
                },
            )?;
            append(
                db,
                chat,
                &ChatEvent::PromptSubmitted {
                    parts: parts.clone(),
                },
            )?;
            append(
                db,
                chat,
                &ChatEvent::TurnStarted {
                    turn_id: TurnId(random_id()),
                },
            )?;
            Ok(Some(parts))
        })
    }

    #[cfg(any(test, not(any(target_os = "macos", windows))))]
    pub(crate) fn queued_idle(&self) -> ApiResult<Vec<ChatId>> {
        self.read(|db| {
            let mut stmt = db.prepare(
                "SELECT id FROM chats WHERE ready=1 AND json_array_length(queue)>0 AND
                    json_extract(status,'$.kind')='idle'",
            )?;
            Ok(stmt
                .query_map([], |r| Ok(ChatId(r.get(0)?)))?
                .collect::<rusqlite::Result<_>>()?)
        })
    }

    pub(crate) fn finish_operation(
        &self,
        chat: &ChatId,
        id: &str,
        error: Option<&str>,
    ) -> ApiResult<()> {
        self.write(|db| {
            let action: Option<String> = db
                .query_row(
                    "SELECT action FROM operations WHERE chat=?1 AND id=?2",
                    params![chat.0, id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(action) = action else {
                return Ok(());
            };
            let event = if let Some(message_id) = id.strip_prefix(super::mail::STEER) {
                super::mail::steer_outcome(db, message_id, error)?
            } else if let Some(reason) = error {
                ChatEvent::ControlFailed {
                    reason: reason.into(),
                }
            } else {
                match decode(action)? {
                    Action::Steer { parts, .. } => ChatEvent::PromptSubmitted { parts },
                    Action::Control {
                        control: ControlAction::SetOption { id, value },
                    } => {
                        // Codex accepts either a named permission profile or a
                        // sandbox override. Restore only the last confirmed one.
                        if let Some(other) = match id.as_str() {
                            "permissions" => Some("sandboxPolicy"),
                            "sandboxPolicy" => Some("permissions"),
                            _ => None,
                        } {
                            db.execute(
                                "DELETE FROM selections WHERE chat=?1 AND id=?2
                                AND EXISTS(SELECT 1 FROM chats WHERE id=?1 AND provider='codex')",
                                params![chat.0, other],
                            )?;
                        }
                        db.execute(
                            "INSERT INTO selections(chat,id,value) VALUES(?1,?2,?3) ON
                            CONFLICT(chat,id) DO UPDATE SET value=excluded.value",
                            params![chat.0, id, value],
                        )?;
                        ChatEvent::Notice {
                            resolved_recovery: None,
                            text: "Provider accepted the setting".into(),
                        }
                    }
                    Action::Control { .. } => ChatEvent::Notice {
                        resolved_recovery: None,
                        text: "Provider accepted the operation".into(),
                    },
                    _ => return Err(anyhow::anyhow!("invalid pending operation").into()),
                }
            };
            append(db, chat, &event)?;
            db.execute(
                "DELETE FROM operations WHERE chat=?1 AND id=?2",
                params![chat.0, id],
            )?;
            Ok(())
        })
    }

    pub(crate) fn selections(&self, chat: &ChatId) -> ApiResult<Vec<(String, String)>> {
        self.read(|db| {
            let mut stmt =
                db.prepare("SELECT id,value FROM selections WHERE chat=?1 ORDER BY id")?;
            Ok(stmt
                .query_map([&chat.0], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?)
        })
    }

    pub(crate) fn remember_initial(
        &self,
        chat: &ChatId,
        model: Option<&str>,
        mode: Option<&str>,
    ) -> ApiResult<()> {
        self.write(|db| {
            for (id, value) in [("model", model), ("mode", mode)] {
                if let Some(value) = value {
                    db.execute(
                        "INSERT OR IGNORE INTO selections(chat,id,value) VALUES(?1,?2,?3)",
                        params![chat.0, id, value],
                    )?;
                }
            }
            Ok(())
        })
    }

    pub(crate) fn forget_selection(&self, chat: &ChatId, id: &str, reason: &str) -> ApiResult<()> {
        self.write(|db|{
            db.execute("DELETE FROM selections WHERE chat=?1 AND id=?2",params![chat.0,id])?;
            append(db,chat,&ChatEvent::ControlFailed{reason:format!("Could not restore the saved {id} setting: {reason}. Choose an available setting to change it.")})?;
            Ok(())
        })
    }

    pub(crate) fn clear_capabilities(&self, chat: &ChatId) -> ApiResult<()> {
        self.write(|db| {
            if capabilities(db, chat)? != SessionCapabilities::default() {
                append(
                    db,
                    chat,
                    &ChatEvent::Capabilities {
                        capabilities: SessionCapabilities::default(),
                    },
                )?;
            }
            Ok(())
        })
    }

    pub(crate) fn fail_operations(&self, chat: &ChatId, reason: &str) -> ApiResult<()> {
        self.write(|db| {
            super::mail::lost_steers(db, chat, reason)?;
            if db.execute("DELETE FROM operations WHERE chat=?1", [&chat.0])? > 0 {
                append(
                    db,
                    chat,
                    &ChatEvent::ControlFailed {
                        reason: reason.into(),
                    },
                )?;
            }
            Ok(())
        })
    }
    pub(crate) fn upload(
        &self,
        chat: &ChatId,
        name: &str,
        mime: &str,
        bytes: &[u8],
    ) -> ApiResult<AttachmentRef> {
        if name.is_empty()
            || name.len() > 255
            || name
                .chars()
                .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
            || matches!(name, "." | "..")
            || bytes.len() > MAX_ATTACHMENT_BYTES
        {
            return Err(HostError::invalid("invalid attachment name or size"));
        }
        if !mime
            .split_once('/')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('/'))
            || mime.len() > 127
            || !mime
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"/.+-_".contains(&b))
            || !valid_content(mime, bytes)
        {
            return Err(HostError::invalid("invalid attachment content type"));
        }
        let hash = digest(bytes);
        let id = digest(encode(&(hash.as_str(), name, mime))?);
        self.write(|db| {
            read_chat(db, chat)?;
            db.execute(
                "INSERT OR IGNORE INTO attachment_blobs(id,content) VALUES(?1,?2)",
                params![hash, bytes],
            )?;
            db.execute(
                "INSERT OR IGNORE INTO attachments(chat,id,blob,name,mime)
                        VALUES(?1,?2,?3,?4,?5)",
                params![chat.0, id, hash, name, mime],
            )?;
            metadata(db, chat, &id)
        })
    }

    pub(crate) fn attachment(
        &self,
        chat: &ChatId,
        id: &str,
    ) -> ApiResult<(AttachmentRef, Vec<u8>)> {
        self.read(|db| {
            let attachment = metadata(db, chat, id)?;
            let bytes = db.query_one(
                "SELECT b.content FROM attachment_blobs b JOIN attachments a ON
                    a.blob=b.id WHERE a.chat=?1 AND a.id=?2",
                params![chat.0, id],
                |r| r.get(0),
            )?;
            Ok((attachment, bytes))
        })
    }

    pub(crate) fn input(&self, chat: &ChatId, parts: &[PromptPart]) -> ApiResult<Vec<Input>> {
        let directory = self.directory(chat)?.directory;
        parts
            .iter()
            .map(|p| match p {
                PromptPart::Text { text } => Ok(Input::Text { text: text.clone() }),
                PromptPart::Resource { path } => Ok(Input::Resource {
                    path: resource(&directory, path)?,
                }),
                PromptPart::Attachment { file } => {
                    let (meta, bytes) = self.attachment(chat, &file.id)?;
                    let dir = self.assets.join(&chat.0);
                    fs::create_dir_all(&dir).context("preparing private attachment directory")?;
                    let path = asset_path(&dir, &meta.id, &meta.name);
                    let mut temp = tempfile::NamedTempFile::new_in(&dir)
                        .context("creating private attachment")?;
                    temp.write_all(&bytes).context("writing attachment")?;
                    // A provider may have edited its earlier temporary copy. Reinstall
                    // the original bytes for every new prompt using the immutable ref.
                    temp.persist(&path).context("installing attachment")?;
                    Ok(Input::File {
                        path,
                        mime: meta.mime,
                    })
                }
            })
            .collect()
    }
}

pub(super) fn queue(db: &Connection, chat: &ChatId) -> ApiResult<Vec<QueuedPrompt>> {
    Ok(decode(db.query_one(
        "SELECT COALESCE((SELECT queue FROM held_queues WHERE chat=?1), queue)
         FROM chats WHERE id=?1",
        [&chat.0],
        |r| r.get(0),
    )?)?)
}

pub(super) fn queue_paused(db: &Connection, chat: &ChatId) -> ApiResult<bool> {
    Ok(db.query_one(
        "SELECT EXISTS(SELECT 1 FROM held_queues WHERE chat=?1)",
        [&chat.0],
        |r| r.get(0),
    )?)
}

pub(super) fn queue_update(
    db: &Connection,
    chat: &ChatId,
    queue: Vec<QueuedPrompt>,
) -> ApiResult<ChatEvent> {
    Ok(ChatEvent::QueueChanged {
        queue,
        paused: queue_paused(db, chat)?,
    })
}
pub(super) fn check_control(
    db: &Connection,
    chat: &ChatId,
    control: &ControlAction,
) -> ApiResult<()> {
    let caps = capabilities(db, chat)?;
    let valid = match control {
        ControlAction::Compact => caps.compact,
        ControlAction::InspectMcp => caps.mcp,
        ControlAction::SetOption { id, value } => caps
            .options
            .iter()
            .any(|opt| opt.id == *id && opt.choices.iter().any(|choice| choice.id == *value)),
        ControlAction::Task { id, operation } => {
            let last: Option<String> = db
                .query_row(
                    "SELECT e.body FROM search_activity a JOIN events e
                     ON e.chat=a.chat AND e.seq=a.latest WHERE a.chat=?1 AND a.id=?2",
                    params![chat.0, id],
                    |r| r.get(0),
                )
                .optional()?;
            matches!(last.map(decode).transpose()?,Some(ChatEvent::Activity{item}) if item.actions.contains(operation))
        }
    };
    if valid {
        Ok(())
    } else {
        Err(HostError::invalid(
            "the provider has not advertised this operation or selection",
        ))
    }
}
