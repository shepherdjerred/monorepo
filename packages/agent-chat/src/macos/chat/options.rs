use super::super::controls::menu_action;
use super::{SendIntent, Target, identify};
use agent_chat_client::Intent;
use agent_chat_protocol::{
    Action, ChatId, ChatPatch, CommandId, ForkChat, PromptPart, QueuedPrompt,
};
use objc2::{MainThreadMarker, MainThreadOnly, rc::Retained};
use objc2_app_kit::*;
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use std::{cell::RefCell, rc::Rc};

pub(super) fn menu(mtm: MainThreadMarker, title: &str, id: &str) -> Retained<NSPopUpButton> {
    let popup =
        NSPopUpButton::initWithFrame_pullsDown(NSPopUpButton::alloc(mtm), NSRect::ZERO, true);
    popup.setControlSize(NSControlSize::Small);
    identify(&popup, id, title);
    popup
}

pub(super) fn begin(mtm: MainThreadMarker, popup: &NSPopUpButton, title: &str) -> Retained<NSMenu> {
    let menu = NSMenu::new(mtm);
    menu.setAutoenablesItems(false);
    let name = NSMenuItem::new(mtm);
    name.setTitle(&NSString::from_str(title));
    menu.addItem(&name);
    popup.setMenu(Some(&menu));
    menu
}
pub(super) fn submenu(mtm: MainThreadMarker, menu: &NSMenu, title: &str) -> Retained<NSMenu> {
    let item = NSMenuItem::new(mtm);
    item.setTitle(&NSString::from_str(title));
    let submenu = NSMenu::new(mtm);
    submenu.setAutoenablesItems(false);
    item.setSubmenu(Some(&submenu));
    menu.addItem(&item);
    submenu
}
pub(super) fn command(
    target: &Rc<RefCell<Target>>,
    send: &SendIntent,
    action: Action,
) -> impl Fn() + 'static {
    let chat = target.borrow().chat.clone();
    let (target, send) = (target.clone(), send.clone());
    move || {
        if target.borrow().chat != chat {
            return;
        }
        let intent = target.borrow_mut().command(action.clone());
        if let Some(i) = intent {
            send(i);
        }
    }
}
pub(super) fn input(
    mtm: MainThreadMarker,
    owner: &NSWindow,
    title: &str,
    prompt: &str,
    value: &str,
    accept: &str,
    done: impl Fn(String) + 'static,
) {
    if owner.attachedSheet().is_some() {
        return;
    }
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(prompt));
    let field = NSTextField::initWithFrame(
        NSTextField::alloc(mtm),
        NSRect::new(NSPoint::ZERO, NSSize::new(360., 24.)),
    );
    field.setStringValue(&NSString::from_str(value));
    field.setAccessibilityLabel(Some(&NSString::from_str(title)));
    alert.setAccessoryView(Some(&field));
    alert.window().setInitialFirstResponder(Some(&field));
    submit_input(
        &alert,
        owner,
        accept,
        move || field.stringValue().to_string(),
        done,
    );
}
fn message_input(
    mtm: MainThreadMarker,
    owner: &NSWindow,
    title: &str,
    prompt: &str,
    value: &str,
    accept: &str,
    done: impl Fn(String) + 'static,
) {
    if owner.attachedSheet().is_some() {
        return;
    }
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(prompt));
    let (scroll, field) = super::text_area(mtm, None);
    scroll.setFrame(NSRect::new(NSPoint::ZERO, NSSize::new(420., 112.)));
    scroll.setBorderType(NSBorderType::BezelBorder);
    field.setEditable(true);
    field.setRichText(false);
    field.setAllowsUndo(true);
    field.setString(&NSString::from_str(value));
    field.setAccessibilityLabel(Some(&NSString::from_str("Message")));
    alert.setAccessoryView(Some(&scroll));
    alert.window().setInitialFirstResponder(Some(&field));
    submit_input(
        &alert,
        owner,
        accept,
        move || field.string().to_string(),
        done,
    );
}
fn submit_input(
    alert: &NSAlert,
    owner: &NSWindow,
    accept: &str,
    read: impl Fn() -> String + 'static,
    done: impl Fn(String) + 'static,
) {
    alert.addButtonWithTitle(&NSString::from_str(accept));
    alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    alert.beginSheetModalForWindow_completionHandler(
        owner,
        Some(&block2::RcBlock::new(move |response| {
            if response == NSAlertFirstButtonReturn {
                let value = read();
                if !value.trim().is_empty() {
                    done(value);
                }
            }
        })),
    );
}
pub(super) fn manage(
    mtm: MainThreadMarker,
    popup: &Retained<NSPopUpButton>,
    chat: &ChatId,
    title: &str,
    pinned: bool,
    archived: bool,
    send: &SendIntent,
) {
    let menu = begin(mtm, popup, "Conversation");
    if let Some(first) = menu.itemAtIndex(0) {
        first.setTitle(&NSString::from_str(""));
        first.setImage(
            NSImage::imageWithSystemSymbolName_accessibilityDescription(
                &NSString::from_str("ellipsis.circle"),
                Some(&NSString::from_str("Conversation actions")),
            )
            .as_deref(),
        );
    }
    let anchor: &NSView = popup;
    management_items(
        &menu,
        objc2::rc::Weak::from_retained(&objc2::Message::retain(anchor)),
        chat,
        title,
        pinned,
        archived,
        send,
    );
}
pub(super) fn management_items(
    menu: &NSMenu,
    anchor: objc2::rc::Weak<NSView>,
    chat: &ChatId,
    title: &str,
    pinned: bool,
    archived: bool,
    send: &SendIntent,
) {
    let mtm = menu.mtm();
    let name = title.to_owned();
    let id = chat.clone();
    let send1 = send.clone();
    let weak = anchor.clone();
    menu_action(mtm, menu, "Rename…", move || {
        if let Some(owner) = weak.load().and_then(|p| p.window()) {
            let id = id.clone();
            let send = send1.clone();
            input(
                mtm,
                &owner,
                "Rename Conversation",
                "Conversation name",
                &name,
                "Rename",
                move |title| {
                    send(Intent::Patch(
                        id.clone(),
                        ChatPatch {
                            title: Some(title),
                            ..Default::default()
                        },
                    ))
                },
            );
        }
    });
    for (label, patch) in [
        (
            if pinned { "Unpin" } else { "Pin" },
            ChatPatch {
                pinned: Some(!pinned),
                ..Default::default()
            },
        ),
        (
            if archived { "Unarchive" } else { "Archive" },
            ChatPatch {
                archived: Some(!archived),
                ..Default::default()
            },
        ),
    ] {
        let send = send.clone();
        let id = chat.clone();
        menu_action(mtm, menu, label, move || {
            send(Intent::Patch(id.clone(), patch.clone()))
        });
    }
    menu.addItem(&NSMenuItem::separatorItem(mtm));
    let id = chat.clone();
    let send = send.clone();
    let weak = anchor;
    menu_action(mtm, menu, "Delete…", move || {
        if let Some(owner) = weak.load().and_then(|p| p.window()) {
            let alert = NSAlert::new(mtm);
            alert.setMessageText(&NSString::from_str("Delete this conversation?"));
            alert.setInformativeText(&NSString::from_str(
                "The host will permanently delete the conversation and its saved draft.",
            ));
            alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            alert
                .addButtonWithTitle(&NSString::from_str("Delete"))
                .setHasDestructiveAction(true);
            let id = id.clone();
            let send = send.clone();
            alert.beginSheetModalForWindow_completionHandler(
                &owner,
                Some(&block2::RcBlock::new(move |r| {
                    if r == NSAlertSecondButtonReturn {
                        send(Intent::Delete(id.clone()));
                    }
                })),
            );
        }
    });
}

pub(super) fn queue(
    mtm: MainThreadMarker,
    popup: &Retained<NSPopUpButton>,
    queue: &[QueuedPrompt],
    paused: bool,
    target: &Rc<RefCell<Target>>,
    send: &SendIntent,
    editor: &Retained<NSTextView>,
) {
    let title = if paused { "Queue paused" } else { "Queued" };
    let menu = begin(mtm, popup, &format!("{title} ({})", queue.len()));
    popup.setHidden(queue.is_empty() && !paused);
    if paused {
        menu_action(
            mtm,
            &menu,
            "Resume queue",
            command(target, send, Action::ResumeQueue),
        );
    }
    for (position, q) in queue.iter().enumerate() {
        let text = q
            .parts
            .iter()
            .filter_map(|p| {
                if let PromptPart::Text { text } = p {
                    Some(text.as_str())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let title = q
            .parts
            .iter()
            .map(PromptPart::label)
            .collect::<Vec<_>>()
            .join(" ");
        let group = submenu(
            mtm,
            &menu,
            &format!(
                "{}. {}",
                position + 1,
                title.chars().take(52).collect::<String>()
            ),
        );
        let weak = objc2::rc::Weak::from_retained(editor);
        let id = q.id.clone();
        let old = q.parts.clone();
        let send1 = send.clone();
        let target1 = target.clone();
        if !q.id.starts_with("agent-batch:") {
            menu_action(mtm, &group, "Edit…", move || {
                if let Some(owner) = weak.load().and_then(|p| p.window()) {
                    let id = id.clone();
                    let old = old.clone();
                    let send = send1.clone();
                    let t = target1.clone();
                    message_input(
                        mtm,
                        &owner,
                        "Edit Queued Message",
                        "Message to send when this turn finishes.",
                        &text,
                        "Save",
                        move |text| {
                            let mut parts = vec![PromptPart::Text { text }];
                            parts.extend(
                                old.iter()
                                    .filter(|p| !matches!(p, PromptPart::Text { .. }))
                                    .cloned(),
                            );
                            command(
                                &t,
                                &send,
                                Action::EditQueued {
                                    id: id.clone(),
                                    parts,
                                },
                            )();
                        },
                    );
                }
            });
        }
        menu_action(
            mtm,
            &group,
            "Remove",
            command(target, send, Action::RemoveQueued { id: q.id.clone() }),
        );
    }
}

pub(super) fn chips(
    mtm: MainThreadMarker,
    scroll: &Retained<NSScrollView>,
    editor: &Retained<NSTextView>,
    target: &Rc<RefCell<Target>>,
    send: &SendIntent,
) {
    use super::super::controls::{button, label, row};
    let current = target.borrow();
    scroll.setHidden(current.parts.is_empty());
    let Some(chat) = current.chat.as_ref() else {
        scroll.setDocumentView(None);
        return;
    };
    let line = row(mtm, 10.);
    for (index, part) in current.parts.iter().enumerate() {
        let pair = row(mtm, 1.);
        let name = part.label();
        let title = cap_label(name);
        if let PromptPart::Attachment { file } = part {
            let (chat, file, send) = (chat.clone(), file.clone(), send.clone());
            let preview = button(mtm, &title, move || {
                send(Intent::Preview(chat.clone(), file.clone()))
            });
            preview.setControlSize(NSControlSize::Small);
            preview.setBezelStyle(NSBezelStyle::AccessoryBar);
            identify(
                &preview,
                &format!("chat.composer.preview.{index}"),
                &format!("Preview {name}"),
            );
            preview.setToolTip(Some(&NSString::from_str(name)));
            pair.addArrangedSubview(&preview);
        } else {
            let name_field = label(mtm, &title);
            name_field.setFont(Some(&NSFont::systemFontOfSize(
                NSFont::smallSystemFontSize(),
            )));
            name_field.setToolTip(Some(&NSString::from_str(name)));
            pair.addArrangedSubview(&name_field);
        }
        let (target, chat, part, editor) =
            (target.clone(), chat.clone(), part.clone(), editor.clone());
        let bar = objc2::rc::Weak::from_retained(scroll);
        let send = send.clone();
        let description = format!("Remove {name}");
        let remove = button(mtm, "×", move || {
            let mut owner = target.borrow_mut();
            if owner.chat.as_ref() != Some(&chat) {
                return;
            }
            owner.parts.retain(|p| p != &part);
            drop(owner);
            editor.didChangeText();
            if let Some(bar) = bar.load() {
                chips(mtm, &bar, &editor, &target, &send);
            }
        });
        remove.setControlSize(NSControlSize::Small);
        remove.setBordered(false);
        if let Some(icon) = NSImage::imageWithSystemSymbolName_accessibilityDescription(
            &NSString::from_str("xmark.circle.fill"),
            None,
        ) {
            remove.setImage(Some(&icon));
            remove.setImagePosition(NSCellImagePosition::ImageOnly);
        }
        identify(
            &remove,
            &format!("chat.composer.remove.{index}"),
            &description,
        );
        remove.setToolTip(Some(&NSString::from_str(&description)));
        pair.addArrangedSubview(&remove);
        line.addArrangedSubview(&pair);
    }
    line.setFrameSize(line.fittingSize());
    scroll.setDocumentView(Some(&line));
}

fn cap_label(name: &str) -> String {
    if name.chars().count() <= 28 {
        return name.into();
    }
    let start = name.chars().take(17).collect::<String>();
    let tail = name.chars().rev().take(9).collect::<Vec<_>>();
    format!("{start}…{}", tail.into_iter().rev().collect::<String>())
}

pub(super) fn insert(
    mtm: MainThreadMarker,
    popup: &Retained<NSPopUpButton>,
    editor: &Retained<NSTextView>,
    target: &Rc<RefCell<Target>>,
    send: &SendIntent,
    notice: &super::Notice,
) {
    let current = target.borrow();
    let Some(chat) = current.chat.clone() else {
        begin(mtm, popup, "Add");
        return;
    };
    let menu = begin(mtm, popup, "Add");
    if let Some(first) = menu.itemAtIndex(0) {
        first.setTitle(&NSString::from_str(""));
        first.setImage(super::session_controls::symbol("plus", "Add").as_deref());
    }
    popup.setImagePosition(NSCellImagePosition::ImageOnly);
    popup.setAccessibilityLabel(Some(&NSString::from_str(
        "Add files, references or commands",
    )));
    let weak = objc2::rc::Weak::from_retained(popup);
    if !current.capabilities.attachments.is_empty() {
        let send = send.clone();
        let id = chat.clone();
        let weak = weak.clone();
        let types = current.capabilities.attachments.join(", ");
        menu_action(mtm, &menu, "Attach File…", move || {
            let Some(owner) = weak.load().and_then(|p| p.window()) else {
                return;
            };
            if owner.attachedSheet().is_some() {
                return;
            }
            let panel = NSOpenPanel::openPanel(mtm);
            panel.setTitle(Some(&NSString::from_str("Attach File")));
            panel.setMessage(Some(&NSString::from_str(&format!(
                "Accepted types: {types}"
            ))));
            panel.setCanChooseFiles(true);
            panel.setCanChooseDirectories(false);
            panel.setAllowsMultipleSelection(false);
            let picker = panel.clone();
            let id = id.clone();
            let send = send.clone();
            panel.beginSheetModalForWindow_completionHandler(
                &owner,
                &block2::RcBlock::new(move |r| {
                    if r == NSModalResponseOK
                        && let Some(path) = picker.URL().and_then(|u| u.path())
                    {
                        send(Intent::Upload(id.clone(), path.to_string().into()));
                    }
                }),
            );
        });
    }
    let t = target.clone();
    let send1 = send.clone();
    let field = editor.clone();
    let notice = notice.clone();
    menu_action(mtm, &menu, "Reference Workspace File…", move || {
        let Some(owner) = weak.load().and_then(|p| p.window()) else {
            return;
        };
        let t = t.clone();
        let send = send1.clone();
        let field = field.clone();
        let notice = notice.clone();
        input(
            mtm,
            &owner,
            "Reference Workspace File",
            "Enter a path relative to this conversation’s checkout.",
            "",
            "Add",
            move |path| {
                if std::path::Path::new(&path)
                    .components()
                    .any(|c| !matches!(c, std::path::Component::Normal(_)))
                {
                    notice("Enter a relative workspace file path.".into());
                    return;
                }
                let mut t = t.borrow_mut();
                let part = PromptPart::Resource { path };
                if !t.parts.contains(&part) {
                    t.parts.push(part);
                    t.edited = true;
                    super::save_draft(&t, &field, &send);
                }
            },
        );
    });
    if !current.capabilities.commands.is_empty() {
        let group = submenu(mtm, &menu, "Provider Commands");
        for cmd in &current.capabilities.commands {
            let editor = editor.clone();
            let cmd = format!("/{}", cmd.trim_start_matches('/'));
            menu_action(mtm, &group, &cmd.clone(), move || {
                let value = editor.string().to_string();
                let addition = format!("{cmd} ");
                editor.setString(&NSString::from_str(&if value.is_empty() {
                    addition
                } else {
                    format!("{addition}{value}")
                }));
                editor.didChangeText();
                if let Some(w) = editor.window() {
                    w.makeFirstResponder(Some(&editor));
                }
            });
        }
    }
    if !current.parts.is_empty() {
        menu.addItem(&NSMenuItem::separatorItem(mtm));
    }
    for part in &current.parts {
        if let PromptPart::Attachment { file } = part {
            let id = chat.clone();
            let file = file.clone();
            let send = send.clone();
            menu_action(mtm, &menu, &format!("Preview {}", file.name), move || {
                send(Intent::Preview(id.clone(), file.clone()))
            });
        }
        let t = target.clone();
        let send = send.clone();
        let editor = editor.clone();
        let id = part.clone();
        menu_action(mtm, &menu, &format!("Remove {}", part.label()), move || {
            let mut t = t.borrow_mut();
            t.parts.retain(|p| p != &id);
            t.edited = true;
            super::save_draft(&t, &editor, &send);
        });
    }
}

pub(super) fn branches(
    mtm: MainThreadMarker,
    popup: &Retained<NSPopUpButton>,
    chat: &agent_chat_protocol::ChatSummary,
    state: &agent_chat_protocol::ChatState,
    send: &SendIntent,
) {
    let files: std::collections::BTreeMap<_, _> = state
        .prompt_parts
        .values()
        .flatten()
        .filter_map(|p| {
            if let PromptPart::Attachment { file } = p {
                Some((&file.id, file))
            } else {
                None
            }
        })
        .collect();
    if !files.is_empty()
        && let Some(menu) = popup.menu()
    {
        let previews = submenu(mtm, &menu, "Conversation Attachments");
        for file in files.into_values() {
            let id = chat.id.clone();
            let file = file.clone();
            let send = send.clone();
            menu_action(mtm, &previews, &file.name.clone(), move || {
                send(Intent::Preview(id.clone(), file.clone()))
            });
        }
    }
    if !state.capabilities.fork || state.checkpoints.is_empty() {
        return;
    }
    let Some(menu) = popup.menu() else {
        return;
    };
    let branches = submenu(mtm, &menu, "Branch After Turn");
    for (index, &sequence) in state.checkpoints.iter().enumerate().rev() {
        let name = format!("{} — branch", chat.title);
        let send = send.clone();
        let id = chat.id.clone();
        let weak = objc2::rc::Weak::from_retained(popup);
        menu_action(mtm, &branches, &format!("Turn {}", index + 1), move || {
            let Some(owner) = weak.load().and_then(|p| p.window()) else {
                return;
            };
            let send = send.clone();
            let id = id.clone();
            input(
                mtm,
                &owner,
                "Branch Conversation",
                "Choose a name for the new conversation.",
                &name,
                "Branch",
                move |title| {
                    send(Intent::Fork(
                        id.clone(),
                        ForkChat {
                            sequence,
                            title,
                            command_id: CommandId::new(),
                        },
                    ))
                },
            );
        });
    }
    let mut source = state
        .messages
        .iter()
        .zip(&state.message_sequences)
        .filter(|(m, _)| m.role == agent_chat_protocol::Role::User)
        .peekable();
    let edit = submenu(mtm, &menu, "Edit and Resend");
    let redo = submenu(mtm, &menu, "Regenerate");
    for (message, &seq) in source.by_ref() {
        let Some(&base) = state.checkpoints.iter().rev().find(|s| **s < seq) else {
            continue;
        };
        let original = state.prompt_parts.get(&seq).cloned().unwrap_or_else(|| {
            vec![PromptPart::Text {
                text: message.text.clone(),
            }]
        });
        let label = original
            .iter()
            .map(PromptPart::label)
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(54)
            .collect::<String>();
        for (menu, editing) in [(&edit, true), (&redo, false)] {
            let send = send.clone();
            let id = chat.id.clone();
            let original = original.clone();
            let weak = objc2::rc::Weak::from_retained(popup);
            let name = format!(
                "{} — {}",
                chat.title,
                if editing { "edited" } else { "regenerated" }
            );
            menu_action(mtm, menu, &label, move || {
                let fork = ForkChat {
                    title: name.clone(),
                    sequence: base,
                    command_id: CommandId::new(),
                };
                if editing {
                    let Some(owner) = weak.load().and_then(|p| p.window()) else {
                        return;
                    };
                    let send = send.clone();
                    let id = id.clone();
                    let text = original
                        .iter()
                        .filter_map(|p| {
                            if let PromptPart::Text { text } = p {
                                Some(text.as_str())
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    let retained = original
                        .iter()
                        .filter(|p| !matches!(p, PromptPart::Text { .. }))
                        .cloned()
                        .collect::<Vec<_>>();
                    message_input(
                        mtm,
                        &owner,
                        "Edit and Resend",
                        "The edited prompt starts a new branch.",
                        &text,
                        "Send on Branch",
                        move |text| {
                            let mut parts = vec![PromptPart::Text { text }];
                            parts.extend_from_slice(&retained);
                            send(Intent::ForkAndSend(id.clone(), fork.clone(), parts));
                        },
                    );
                } else {
                    send(Intent::ForkAndSend(id.clone(), fork, original.clone()));
                }
            });
        }
    }
    if edit.numberOfItems() == 0 {
        if let Some(i) = menu.itemWithTitle(&NSString::from_str("Edit and Resend")) {
            i.setHidden(true);
        }
        if let Some(i) = menu.itemWithTitle(&NSString::from_str("Regenerate")) {
            i.setHidden(true);
        }
    }
}
