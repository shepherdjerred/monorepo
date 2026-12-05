//! Native modal interactions for infrequent actions such as pairing and renaming.
use super::*;
use crate::windows::{
    dialog::{Field, Form},
    native::alert,
};
use agent_chat_protocol::{ChatPatch, ForkChat, LinkPeer, LinkedHost};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

#[derive(Clone)]
pub(super) enum Dialog {
    Pair,
    Forget(usize),
    Rename(ChatId, String),
    Delete(ChatId, String),
    EditQueue(ChatId, String, Vec<PromptPart>),
    Fork {
        chat: ChatId,
        sources: Vec<ForkSource>,
        title: String,
        mode: ForkMode,
    },
    Preview(ChatId, Vec<agent_chat_protocol::AttachmentRef>),
    ManageLinks(Vec<LinkedHost>),
    AcceptLink(String),
    Details(String, String),
}

#[derive(Clone, Copy)]
pub(super) enum ForkMode {
    Branch,
    Edit,
    Regenerate,
}

#[derive(Clone)]
pub(super) struct ForkSource {
    pub label: String,
    pub sequence: u64,
    pub parts: Vec<PromptPart>,
}

impl Dialog {
    pub(super) fn show(self, owner: HWND) -> Option<Intent> {
        match self {
            Self::Pair => {
                let value = Form::new(
                    "Connect to a host",
                    "Pair",
                    vec![
                        ("Host HTTPS address", Field::Text(String::new())),
                        (
                            "SHA-256 certificate fingerprint",
                            Field::Text(String::new()),
                        ),
                        ("One-time pairing code", Field::Secret),
                    ],
                )
                .show(owner)?;
                Some(Intent::Pair {
                    addr: value.text[0].trim().to_owned(),
                    pin: value.text[1].trim().to_owned(),
                    code: value.text[2].trim().to_owned(),
                })
            }
            Self::Forget(index) => {
                confirm(owner, "Forget host", "Remove this saved host connection?")
                    .then_some(Intent::Forget(index))
            }
            Self::Rename(id, title) => {
                let value = Form::new("Rename chat", "Rename", vec![("Title", Field::Text(title))])
                    .show(owner)?;
                let title = value.text[0].trim();
                (!title.is_empty()).then(|| {
                    Intent::Patch(
                        id,
                        ChatPatch {
                            title: Some(title.to_owned()),
                            ..ChatPatch::default()
                        },
                    )
                })
            }
            Self::Delete(id, title) => confirm(
                owner,
                "Delete chat",
                &format!("Permanently delete {title}?"),
            )
            .then_some(Intent::Delete(id)),
            Self::EditQueue(chat, id, mut parts) => {
                let index = parts
                    .iter()
                    .position(|part| matches!(part, PromptPart::Text { .. }));
                let text = index
                    .and_then(|index| match &parts[index] {
                        PromptPart::Text { text } => Some(text.clone()),
                        _ => None,
                    })
                    .unwrap_or_default();
                let value = Form::new(
                    "Edit follow-up",
                    "Save",
                    vec![("Message", Field::Multiline(text))],
                )
                .show(owner)?;
                let text = value.text.into_iter().next()?;
                match (index, text.trim().is_empty()) {
                    (Some(index), true) => {
                        parts.remove(index);
                    }
                    (Some(index), false) => parts[index] = PromptPart::Text { text },
                    (None, false) => parts.insert(0, PromptPart::Text { text }),
                    (None, true) => {}
                }
                (!parts.is_empty()).then(|| {
                    Intent::Command(
                        chat,
                        ChatCommand {
                            id: CommandId::new(),
                            action: Action::EditQueued { id, parts },
                        },
                    )
                })
            }
            Self::Fork {
                chat,
                sources,
                title,
                mode,
            } => {
                let value = Form::new(
                    "Branch conversation",
                    "Branch",
                    vec![
                        (
                            "Source",
                            Field::Choice(
                                sources.iter().map(|source| source.label.clone()).collect(),
                                sources.len().saturating_sub(1),
                            ),
                        ),
                        ("Branch title", Field::Text(format!("{title} (branch)"))),
                    ],
                )
                .show(owner)?;
                let source = sources.get(value.index[0]?)?;
                let fork = ForkChat {
                    command_id: CommandId::new(),
                    title: value.text[1].trim().to_owned(),
                    sequence: source.sequence,
                };
                match mode {
                    ForkMode::Branch => Some(Intent::Fork(chat, fork)),
                    ForkMode::Edit => Some(Intent::ForkAndSend(
                        chat,
                        fork,
                        edit_parts(owner, source.parts.clone())?,
                    )),
                    ForkMode::Regenerate => {
                        Some(Intent::ForkAndSend(chat, fork, source.parts.clone()))
                    }
                }
            }
            Self::Preview(chat, files) => {
                let selected = Form::new(
                    "Sent attachments",
                    "Preview",
                    vec![(
                        "File",
                        Field::Choice(files.iter().map(|file| file.name.clone()).collect(), 0),
                    )],
                )
                .show(owner)?
                .index[0]?;
                Some(Intent::Preview(chat, files.get(selected)?.clone()))
            }
            Self::ManageLinks(peers) => {
                let mut choices = vec![
                    "Invite another host".into(),
                    "Accept a host invitation".into(),
                ];
                choices.extend(peers.iter().map(|peer| format!("Unlink {}", peer.name)));
                let value = Form::new(
                    "Linked agent hosts",
                    "Continue",
                    vec![("Host-to-host messaging", Field::Choice(choices, 0))],
                )
                .show(owner)?;
                match value.index[0]? {
                    0 => Some(Intent::InviteHost),
                    1 => Some(Intent::PrepareLink),
                    index => {
                        let peer = peers.get(index - 2)?;
                        confirm(
                            owner,
                            "Unlink host",
                            &format!("Remove the link with {}?", peer.name),
                        )
                        .then(|| Intent::UnlinkHost(peer.id.clone()))
                    }
                }
            }
            Self::AcceptLink(address) => {
                let value = Form::new(
                    "Link an agent host",
                    "Link hosts",
                    vec![
                        ("Inviting host HTTPS address", Field::Text(String::new())),
                        (
                            "Inviting host SHA-256 fingerprint",
                            Field::Text(String::new()),
                        ),
                        ("One-time invitation code", Field::Secret),
                        ("This PC’s reachable HTTPS address", Field::Text(address)),
                    ],
                )
                .show(owner)?;
                Some(Intent::LinkHost(LinkPeer {
                    url: value.text[0].trim().to_owned(),
                    certificate_sha256: value.text[1].trim().to_owned(),
                    code: value.text[2].trim().to_owned(),
                    return_url: value.text[3].trim().to_owned(),
                }))
            }
            Self::Details(title, details) => {
                Form::new(&title, "Done", vec![("Details", Field::Display(details))]).show(owner);
                None
            }
        }
    }
}

fn edit_parts(owner: HWND, parts: Vec<PromptPart>) -> Option<Vec<PromptPart>> {
    let (original, mut attachments): (Vec<_>, Vec<_>) = parts
        .into_iter()
        .partition(|part| matches!(part, PromptPart::Text { .. }));
    let text = original
        .iter()
        .map(PromptPart::label)
        .collect::<Vec<_>>()
        .join("\n");
    let value = Form::new(
        "Edit and resend",
        "Send",
        vec![("Message", Field::Multiline(text))],
    )
    .show(owner)?;
    let text = value.text.into_iter().next()?;
    if !text.trim().is_empty() {
        attachments.insert(0, PromptPart::Text { text });
    }
    (!attachments.is_empty()).then_some(attachments)
}

fn confirm(owner: HWND, title: &str, prompt: &str) -> bool {
    alert(
        owner,
        title,
        prompt,
        MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
    ) == IDYES
}
