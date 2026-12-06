//! Black-box acceptance through AppKit's real views, accessibility names and target-action dispatch.
use crate::chat::ChatPanel;
use agent_chat_client::{ClientState, Intent};
use agent_chat_protocol::{
    Action, ChatEvent, ChatId, ChatSummary, DecisionId, DecisionOption, HostInfo, PendingDecision,
    ProviderInfo, TurnStatus,
};
use objc2::{DowncastTarget, MainThreadMarker, MainThreadOnly, Message, rc::Retained, sel};
use objc2_app_kit::{
    NSAccessibility, NSAppearance, NSAppearanceCustomization, NSApplication, NSBackingStoreType,
    NSBitmapImageFileType, NSBox, NSBoxType, NSButton, NSColor, NSPopUpButton, NSScrollView,
    NSTextField, NSTextInputClient, NSTextView, NSTitlePosition, NSView, NSWindow,
    NSWindowStyleMask,
};
use objc2_foundation::{NSDictionary, NSPoint, NSRange, NSRect, NSSize, NSString};
use std::{cell::RefCell, path::Path, rc::Rc};

#[expect(
    unsafe_code,
    reason = "AppKit supplies this drag session object; tests send the same native selectors in-process"
)]
mod drop_fixture {
    use objc2::{DefinedClass, MainThreadOnly, define_class, msg_send, rc::Retained};
    use objc2_app_kit::{NSDragOperation, NSPasteboard, NSTextView};
    use objc2_foundation::NSObject;
    define_class!(
        // SAFETY: this main-thread-only fixture exposes the two selectors queried for a media drop.
        #[unsafe(super(NSObject))]
        #[thread_kind=MainThreadOnly]
        #[name="AgentChatFixtureDragSession"]
        #[ivars=Retained<NSPasteboard>]
        struct DragSession;
        impl DragSession {
            #[unsafe(method_id(draggingPasteboard))]
            fn board(&self)->Retained<NSPasteboard>{self.ivars().clone()}
            #[unsafe(method(draggingSourceOperationMask))]
            fn operations(&self)->NSDragOperation{NSDragOperation::Copy}
        }
    );
    pub(super) fn drop_png(editor: &NSTextView, board: &Retained<NSPasteboard>) {
        let session = DragSession::alloc(editor.mtm()).set_ivars(board.clone());
        // SAFETY: the initialized NSObject exposes the live pasteboard and source mask required by
        // the native NSDraggingDestination callbacks registered on this editor.
        unsafe {
            let session: Retained<DragSession> = msg_send![super(session), init];
            let accept: NSDragOperation = msg_send![editor,draggingEntered:&*session];
            assert_eq!(accept, NSDragOperation::Copy);
            let success: bool = msg_send![editor,performDragOperation:&*session];
            assert!(success);
        }
    }
}

fn find<T: DowncastTarget>(root: &NSView, id: &str) -> Option<Retained<T>> {
    if root
        .accessibilityIdentifier()
        .is_some_and(|found| found.to_string() == id)
    {
        return root.retain().downcast().ok();
    }
    root.subviews().iter().find_map(|child| find(&child, id))
}

fn fixture() -> ClientState {
    let mut state = ClientState {
        online: true,
        host: Some(HostInfo {
            name: "MacBook".into(),
            scratch_chats: false,
            projects: vec![agent_chat_protocol::ProjectInfo {
                id: "project".into(),
                name: "Agent Chat".into(),
            }],
            providers: vec![ProviderInfo {
                id: "codex".into(),
                name: "Codex".into(),
                available: true,
                models: vec![],
                modes: vec![],
            }],
        }),
        selected: Some(ChatSummary {
            id: ChatId("chat-native".into()),
            title: "Review the pairing flow".into(),
            project_id: "project".into(),
            provider_id: "codex".into(),
            status: TurnStatus::Idle,
        }),
        host_identity: Some(agent_chat_client::HostIdentity::Local {
            certificate_sha256: "a".repeat(64),
        }),
        ..Default::default()
    };
    for event in [
        ChatEvent::UserMessage {
            text: "Review the desktop and iPhone pairing flow.".into(),
        },
        ChatEvent::AssistantDelta {
            text: "Checking the project.".into(),
        },
        ChatEvent::DecisionRequested {
            decision: PendingDecision {
                id: DecisionId("permission".into()),
                kind: agent_chat_protocol::RequestKind::ApproveAction,
                prompt: "Edit the project?".into(),
                options: vec![DecisionOption {
                    id: "deny".into(),
                    label: "Deny".into(),
                }],
                accepts_text: false,
                max_reply_chars: None,
            },
        },
    ] {
        state.state.apply(&event).expect("ordered fixture");
    }
    state
}

#[path = "composer.rs"]
mod composer_checks;
#[path = "footer.rs"]
mod footer;

#[expect(
    unsafe_code,
    reason = "AppKit window initializer and typed text command from the test main thread"
)]
pub(super) fn run() {
    let mtm = MainThreadMarker::new().expect("main-thread native test");
    let _app = NSApplication::sharedApplication(mtm);
    let calls = Rc::new(RefCell::new(Vec::new()));
    let command_count = || {
        calls
            .borrow()
            .iter()
            .filter(|i| matches!(i, Intent::Command(..)))
            .count()
    };
    let notices = Rc::new(RefCell::new(Vec::new()));
    let mut panel = ChatPanel::new(
        mtm,
        {
            let calls = calls.clone();
            Rc::new(move |i| calls.borrow_mut().push(i))
        },
        {
            let notices = notices.clone();
            Rc::new(move |msg| notices.borrow_mut().push(msg))
        },
    );
    let frame = NSRect::new(NSPoint::new(0., 0.), NSSize::new(790., 560.));
    // SAFETY: All values are valid AppKit constants; the offscreen window is owned here.
    let window = unsafe {
        NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            NSWindowStyleMask::Titled,
            NSBackingStoreType::Buffered,
            false,
        )
    };
    // The compositor normally supplies the window backdrop. Include the same
    // semantic background in the offscreen bitmap so exported PNGs are opaque.
    let backdrop = NSBox::initWithFrame(NSBox::alloc(mtm), frame);
    backdrop.setBoxType(NSBoxType::Custom);
    backdrop.setTitlePosition(NSTitlePosition::NoTitle);
    backdrop.setContentViewMargins(NSSize::new(0., 0.));
    backdrop.setBorderWidth(0.);
    backdrop.setFillColor(&NSColor::windowBackgroundColor());
    window.setContentView(Some(&backdrop));
    let parent = backdrop.contentView().expect("native content view");
    super::controls::pin(&panel.view, &parent);
    panel.adjust_measure(frame.size.width);
    footer::verify(&window, &backdrop, &parent, &mut panel, &calls);
    calls.borrow_mut().clear();
    let mut state = fixture();
    let worker_info =
        find::<NSTextField>(panel.inspector_view(), "chat.worker.status").expect("worker status");
    let upgrade =
        find::<NSButton>(panel.inspector_view(), "chat.worker.upgrade").expect("worker upgrade");
    state.worker = Some(agent_chat_protocol::WorkerStatus {
        chat_id: ChatId("chat-native".into()),
        coordinator_build: "3".repeat(64),
        worker_build: Some("2".repeat(64)),
        available_build: "3".repeat(64),
        running: true,
        upgrade_available: true,
        can_upgrade: true,
        targeted_stop: true,
    });
    panel.update(&state);
    assert!(
        !upgrade.isEnabled(),
        "an outstanding approval prevents replacement"
    );
    assert!(
        worker_info
            .stringValue()
            .to_string()
            .contains(&"2".repeat(12))
    );
    assert!(
        worker_info
            .toolTip()
            .expect("full build identifiers")
            .to_string()
            .contains(&"2".repeat(64))
    );
    state.worker = None;
    panel.update(&state);
    assert!(
        upgrade.isHidden(),
        "an older host does not advertise worker replacement"
    );
    parent.layoutSubtreeIfNeeded();
    let history = find::<NSTextView>(&parent, "chat.transcript").expect("native transcript");
    let composer = find::<NSTextView>(&parent, "chat.composer").expect("multiline native composer");
    let scroll: Retained<NSScrollView> = history
        .enclosingScrollView()
        .expect("scrollable transcript");
    assert!(
        scroll.frame().size.height > 80.,
        "history frame {:?}",
        scroll.frame()
    );
    assert!(
        history
            .string()
            .to_string()
            .contains("Checking the project.")
    );
    let deny =
        find::<NSButton>(&parent, "chat.decision.option.deny").expect("native approval control");
    let center = deny.bounds().mid();
    let hit = parent
        .hitTest(deny.convertPoint_toView(center, Some(&backdrop)))
        .expect("the inline approval receives pointer events");
    assert!(
        hit.isDescendantOf(&deny),
        "approval button is covered by {hit:?}"
    );
    for (name, appearance) in [
        ("light", "NSAppearanceNameAqua"),
        ("dark", "NSAppearanceNameDarkAqua"),
    ] {
        let appearance = NSAppearance::appearanceNamed(&NSString::from_str(appearance))
            .expect("system appearance");
        window.setAppearance(Some(&appearance));
        parent.layoutSubtreeIfNeeded();
        if let Some(dir) = std::env::args_os()
            .nth(1)
            .filter(|arg| !arg.to_string_lossy().starts_with('-'))
        {
            render(
                &backdrop,
                &Path::new(&dir).join(format!("mac-appkit-chat-{name}.png")),
            );
        }
    }
    // SAFETY: The button's retained action target takes a single AppKit sender.
    unsafe { deny.performClick(None) };
    assert!(
        matches!(calls.borrow().last(), Some(Intent::Command(_, cmd)) if matches!(&cmd.action, Action::Answer{option_id,..} if option_id == "deny"))
    );
    state
        .state
        .apply(&ChatEvent::DecisionAnswered {
            decision_id: DecisionId("permission".into()),
            option_id: "deny".into(),
        })
        .expect("valid answer");
    state
        .state
        .apply(&ChatEvent::TurnFinished)
        .expect("turn finished");
    panel.update(&state);
    let compose_id = Retained::as_ptr(&composer);
    // SAFETY: The retained control still has its typed action; a withdrawn
    // decision must no longer queue a second answer even if invoked indirectly.
    unsafe { deny.performClick(None) };
    assert_eq!(command_count(), 1);
    assert!(window.makeFirstResponder(Some(&composer)));
    let editor_scroll = composer.enclosingScrollView().expect("editor scroll view");
    let height_after_typing = |text: &str| {
        composer.setString(&NSString::from_str(text));
        composer.didChangeText();
        parent.layoutSubtreeIfNeeded();
        editor_scroll.frame().size.height
    };
    let one = height_after_typing("one");
    let two = height_after_typing("one\ntwo");
    let six = height_after_typing("one\ntwo\nthree\nfour\nfive\nsix");
    let seven = height_after_typing("one\ntwo\nthree\nfour\nfive\nsix\nseven");
    assert!(
        two > one && six > two,
        "editor grows with its draft: {one}, {two}, {six}"
    );
    assert!((six - seven).abs() <= 1., "editor scrolls beyond six lines");
    composer_checks::wrapping_and_chips(&window, &parent, &mut panel, &state, &composer, &calls);
    composer.setString(&NSString::from_str("draft 🦀"));
    composer.didChangeText();
    assert!(
        matches!(calls.borrow().last(),Some(Intent::SaveDraft(_,draft)) if draft.text=="draft 🦀")
    );
    composer.setSelectedRange(NSRange::new(2, 1));
    history.setSelectedRange(NSRange::new(1, 2));
    state
        .state
        .apply(&ChatEvent::AssistantDelta {
            text: "After the reply.".into(),
        })
        .expect("stream update");
    panel.update(&state);
    assert_eq!(composer.string().to_string(), "draft 🦀");
    assert_eq!(history.selectedRange(), NSRange::new(1, 2));
    assert_eq!(composer.selectedRange(), NSRange::new(2, 1));
    assert_eq!(
        Retained::as_ptr(&find::<NSTextView>(&parent, "chat.composer").expect("same editor")),
        compose_id
    );
    assert_eq!(
        window
            .firstResponder()
            .as_deref()
            .map(|r| r as *const _ as usize),
        Some(compose_id as usize)
    );
    // SAFETY: insertNewline: and insertLineBreak: are standard AppKit text-system selectors.
    unsafe {
        composer.doCommandBySelector(sel!(insertLineBreak:));
    }
    assert_eq!(command_count(), 1, "line breaks do not submit a message");
    composer.setString(&NSString::from_str(""));
    // SAFETY: Real text-input clients accept NSString marked text, a cursor
    // in that string and NSNotFound to replace the current selection.
    unsafe {
        composer.setMarkedText_selectedRange_replacementRange(
            &NSString::from_str("に"),
            NSRange::new(1, 0),
            NSRange::new(objc2_foundation::NSNotFound as usize, 0),
        );
    }
    assert!(composer.hasMarkedText());
    // SAFETY: A supported text command while the IME owns a marked range.
    unsafe { composer.doCommandBySelector(sel!(insertNewline:)) };
    assert_eq!(
        command_count(),
        1,
        "IME confirmation must not send the draft"
    );
    composer.unmarkText();
    composer.setString(&NSString::from_str("submit this"));
    composer.didChangeText();
    // SAFETY: -doCommandBySelector: receives the supported standard insertNewline: action.
    unsafe {
        composer.doCommandBySelector(sel!(insertNewline:));
    }
    assert!(
        matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,Action::Send{text} if text=="submit this"))
    );
    composer.setString(&NSString::from_str("changed while submitting"));
    panel.accepted("submit this");
    assert_eq!(composer.string().to_string(), "changed while submitting");
    state
        .state
        .apply(&ChatEvent::AssistantDelta {
            text: "\nAn earlier line with 🦀 and 日本語.".repeat(160),
        })
        .expect("long transcript");
    panel.update(&state);
    parent.layoutSubtreeIfNeeded();
    history.scrollRangeToVisible(NSRange::new(0, 0));
    let reading_from = scroll.documentVisibleRect().origin.y;
    let anchor = panel.reading_anchor();
    assert!(anchor.is_some(), "reader has a stable visible position");
    history.scrollRangeToVisible(NSRange::new(history.string().length(), 0));
    panel.restore_reading_anchor(anchor);
    assert!((scroll.documentVisibleRect().origin.y - reading_from).abs() < 2.);
    assert!(history.bounds().size.height > scroll.contentSize().height * 2.);
    state
        .state
        .apply(&ChatEvent::AssistantDelta {
            text: "\nNew tail.".into(),
        })
        .expect("new tail");
    panel.update(&state);
    parent.layoutSubtreeIfNeeded();
    assert!(
        (scroll.documentVisibleRect().origin.y - reading_from).abs() < 1.,
        "reading position changed"
    );
    assert!(notices.borrow().is_empty());
    let jump = find::<NSButton>(&parent, "chat.jumpToLatest").expect("follow latest affordance");
    assert!(!jump.isHiddenOrHasHiddenAncestor());
    // SAFETY: the view owns the live target for this control.
    unsafe { jump.performClick(None) };
    parent.layoutSubtreeIfNeeded();
    assert!(scroll.documentVisibleRect().origin.y > reading_from);
    history.scrollRangeToVisible(NSRange::new(0, 0));
    let pending = PendingDecision {
        id: DecisionId("question".into()),
        kind: agent_chat_protocol::RequestKind::AnswerQuestion,
        prompt: "Choose a target".into(),
        options: ["first", "second", "last"]
            .map(|id| DecisionOption {
                id: id.into(),
                label: "Project".into(),
            })
            .to_vec(),
        accepts_text: true,
        max_reply_chars: Some(2),
    };
    state
        .state
        .apply(&ChatEvent::DecisionRequested {
            decision: pending.clone(),
        })
        .expect("second question");
    panel.update(&state);
    parent.layoutSubtreeIfNeeded();
    let review =
        find::<NSButton>(&parent, "chat.reviewRequest").expect("offscreen approval shortcut");
    assert!(!review.isHiddenOrHasHiddenAncestor());
    // SAFETY: the retained button sends its own installed review action.
    unsafe { review.performClick(None) };
    parent.layoutSubtreeIfNeeded();
    assert!(scroll.documentVisibleRect().origin.y > reading_from);
    let menu = find::<NSPopUpButton>(&parent, "chat.decision.options").expect("choice menu");
    assert_eq!(
        menu.numberOfItems(),
        4,
        "provider options with duplicate labels remain distinct"
    );
    let answer =
        find::<NSTextField>(&parent, "chat.decision.reply").expect("native written answer");
    let submit = find::<NSButton>(&parent, "chat.decision.submit").expect("submit written answer");
    answer.setStringValue(&NSString::from_str("too long"));
    // SAFETY: This AppKit control has its native typed action target installed.
    unsafe { submit.performClick(None) };
    assert_eq!(notices.borrow().len(), 1);
    assert_eq!(command_count(), 2);
    answer.setStringValue(&NSString::from_str("🦀a"));
    state
        .state
        .apply(&ChatEvent::ToolActivity {
            text: "Background work".into(),
        })
        .expect("background update");
    panel.update(&state);
    assert_eq!(answer.stringValue().to_string(), "🦀a");
    // SAFETY: The submit button sends a standard click to its live typed target.
    unsafe { submit.performClick(None) };
    assert!(
        matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,
        Action::Reply {decision_id,text} if decision_id == &pending.id && text == "🦀a"))
    );
    rich_controls(&mut panel, &mut state, &parent, &composer, &calls);
}

#[expect(
    unsafe_code,
    reason = "target-action and fixture pasteboard lifetime are controlled by the test"
)]
fn rich_controls(
    panel: &mut ChatPanel,
    state: &mut ClientState,
    parent: &NSView,
    composer: &NSTextView,
    calls: &Rc<RefCell<Vec<Intent>>>,
) {
    use agent_chat_protocol::{
        ActivityItem, ActivityKind, AttachmentRef, ControlAction, Draft, PromptPart,
        SessionCapabilities,
    };
    use objc2_app_kit::{NSMenuItem, NSPasteboard, NSSegmentedControl, NSTextFinderAction};
    let mtm = MainThreadMarker::new().expect("main thread");
    let chat = state.selected.as_ref().expect("fixture chat").id.clone();
    let capabilities = SessionCapabilities {
        steer: true,
        compact: true,
        mcp: true,
        attachments: vec!["image/png".into()],
        commands: vec!["review".into()],
        options: footer::settings(),
        ..Default::default()
    };
    for event in [
        ChatEvent::Capabilities { capabilities },
        ChatEvent::ProviderTurn {
            id: "active-turn".into(),
        },
        ChatEvent::Activity {
            item: ActivityItem {
                id: "agent-1".into(),
                kind: ActivityKind::Agent,
                title: "Review agent".into(),
                body: "Inspect the proposed change".into(),
                status: "running".into(),
                actions: vec!["stop".into()],
                ..Default::default()
            },
        },
    ] {
        state.state.apply(&event).expect("fixture events");
    }
    let clicked = Rc::new(std::cell::Cell::new(0));
    let read = clicked.clone();
    panel.enable_disclosure(move |seq| read.set(seq));
    panel.update(state);
    let seq = *state
        .state
        .activity_sequences
        .last()
        .expect("activity position");
    let transcript = find::<NSTextView>(parent, "chat.transcript").expect("transcript");
    let url = objc2_foundation::NSURL::URLWithString(&NSString::from_str(&format!(
        "agentchat-activity:{seq}"
    )))
    .expect("disclosure URL");
    let offset = transcript
        .string()
        .rangeOfString(&NSString::from_str("Review agent"))
        .location;
    // SAFETY: the URL and index refer to the transcript's current native link.
    unsafe {
        transcript.clickedOnLink_atIndex(&url, offset);
    }
    assert_eq!(clicked.get(), seq);
    panel.toggle_disclosure(seq);
    panel.update(state);
    assert!(
        transcript
            .string()
            .to_string()
            .contains("Inspect the proposed change")
    );
    let inspector = panel.inspector_view();
    let tabs =
        find::<NSSegmentedControl>(inspector, "chat.sections").expect("native inspector switch");
    panel.inspect_sequence(seq);
    assert_eq!(
        tabs.selectedSegment(),
        1,
        "agent opens in the Agents section"
    );
    let revealed = Rc::new(std::cell::Cell::new(0));
    let position = revealed.clone();
    panel.on_inspector_jump(Rc::new(move |seq| position.set(seq)));
    let show = find::<NSButton>(inspector, "chat.activity.jump").expect("reveal original event");
    // SAFETY: the button owns the native target for its reveal action.
    unsafe { show.performClick(None) };
    assert_eq!(revealed.get(), seq);
    let detail = find::<NSTextView>(inspector, "chat.activity.detail").expect("inspector text");
    assert_eq!(detail.string().to_string(), "Inspect the proposed change");
    let actions = find::<NSPopUpButton>(inspector, "chat.activity.actions").expect("agent actions");
    actions
        .menu()
        .expect("actions")
        .performActionForItemAtIndex(1);
    assert!(
        matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,Action::Control{control:ControlAction::Task{id,operation}} if id=="agent-1" && operation=="stop"))
    );
    panel.update(state);
    let settings = find::<NSPopUpButton>(parent, "chat.more")
        .expect("additional session settings")
        .menu()
        .expect("settings menu");
    assert_eq!(
        settings.indexOfItemWithTitle(&NSString::from_str("Inspect MCP Servers")),
        -1
    );
    {
        let (title, expected) = ("Compact Context", ControlAction::Compact);
        panel.update(state);
        let item = settings.indexOfItemWithTitle(&NSString::from_str(title));
        assert!(item > 0);
        settings.performActionForItemAtIndex(item);
        assert!(
            matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,Action::Control{control} if control==&expected))
        );
    }
    tabs.setSelectedSegment(0);
    // SAFETY: the selector and its target belong to the same control.
    unsafe {
        tabs.sendAction_to(tabs.action(), tabs.target().as_deref());
    }
    panel.update(state);
    let paste = NSPasteboard::pasteboardWithUniqueName();
    let png = NSString::from_str("public.png");
    let bytes = b"\x89PNG\r\n\x1a\nfixture";
    paste.setData_forType(Some(&objc2_foundation::NSData::with_bytes(bytes)), &png);
    assert!(composer.readSelectionFromPasteboard_type(&paste, &png));
    assert!(
        matches!(calls.borrow().last(),Some(Intent::UploadData(id,name,data)) if *id==chat && name=="Clipboard.png" && data==bytes)
    );
    assert!(composer.registeredDraggedTypes().containsObject(&png));
    drop_fixture::drop_png(composer, &paste);
    assert!(matches!(calls.borrow().iter().rev().take(2).filter(|intent|matches!(intent,Intent::UploadData(id,name,data) if *id==chat && name=="Clipboard.png" && data==bytes)).count(),2));
    paste.clearContents();
    let file = AttachmentRef {
        id: "preview".into(),
        name: "example.png".into(),
        mime: "image/png".into(),
        size: 16,
    };
    panel.uploaded(&chat, &file);
    panel.update(state);
    let insert = find::<NSPopUpButton>(parent, "chat.insert")
        .expect("attachments")
        .menu()
        .expect("attachments menu");
    let preview = insert.indexOfItemWithTitle(&NSString::from_str("Preview example.png"));
    assert!(preview >= 0);
    insert.performActionForItemAtIndex(preview);
    assert!(
        matches!(calls.borrow().last(),Some(Intent::Preview(id,asset)) if *id==chat && asset==&file)
    );
    composer.setString(&NSString::from_str("Recheck this"));
    composer.didChangeText();
    let steer = find::<NSButton>(parent, "chat.steer").expect("active steering");
    // SAFETY: the control retains its registered single-sender callback.
    unsafe {
        steer.performClick(None);
    }
    assert!(
        matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,Action::Steer{turn_id,parts} if turn_id=="active-turn" && parts.len()==2))
    );
    panel.restore_draft(
        &chat,
        &Draft {
            text: "old echo".into(),
            parts: vec![],
        },
    );
    assert_eq!(composer.string().to_string(), "Recheck this");
    panel.submitted(
        &chat,
        &[
            PromptPart::Text {
                text: "Recheck this".into(),
            },
            PromptPart::Attachment { file },
        ],
    );
    assert_eq!(composer.string().to_string(), "");
    let type_at_end = |value: &str| {
        let value = NSString::from_str(value);
        composer.setString(&value);
        composer.setSelectedRange(NSRange::new(value.length(), 0));
        composer.didChangeText();
    };
    // SAFETY: insertTab: is an editing command implemented by the native composer delegate.
    let tab = || unsafe {
        composer.doCommandBySelector(sel!(insertTab:));
    };
    type_at_end("/re");
    tab();
    assert_eq!(composer.string().to_string(), "/review ");
    type_at_end("Look at @s");
    assert!(matches!(calls.borrow().last(),Some(Intent::Files(id,q)) if *id==chat && q=="s"));
    state.file_query = "s".into();
    state.files = vec!["src/".into()];
    panel.update(state);
    tab();
    assert_eq!(composer.string().to_string(), "Look at @src/");
    assert!(matches!(calls.borrow().last(),Some(Intent::Files(id,q)) if *id==chat && q=="src/"));
    state.file_query = "src/".into();
    state.files = vec!["src/main.rs".into()];
    panel.update(state);
    tab();
    assert_eq!(composer.string().to_string(), "Look at ");
    assert!(
        matches!(calls.borrow().last(),Some(Intent::SaveDraft(id,d)) if *id==chat && matches!(d.parts.as_slice(),[PromptPart::Resource{path}] if path=="src/main.rs"))
    );
    let find_item = NSMenuItem::new(mtm);
    find_item.setTag(NSTextFinderAction::ShowFindInterface.0);
    panel.find(&find_item);
    panel.reveal(1);
    let position = panel.checkpoint_reading();
    panel.resume_reading(&position);
    assert_eq!(
        panel.checkpoint_draft().0.text,
        composer.string().to_string()
    );
    let follow = vec![
        PromptPart::Text {
            text: "Check the retry path".into(),
        },
        PromptPart::Resource {
            path: "src/main.rs".into(),
        },
    ];
    state
        .state
        .apply(&ChatEvent::QueueChanged {
            paused: false,
            queue: vec![agent_chat_protocol::QueuedPrompt {
                id: "next".into(),
                parts: follow.clone(),
            }],
        })
        .expect("queued prompt");
    panel.update(state);
    let queued = find::<NSPopUpButton>(parent, "chat.queue")
        .expect("queued prompt")
        .menu()
        .expect("queue menu");
    let queued = queued
        .itemAtIndex(1)
        .expect("queued entry")
        .submenu()
        .expect("queue actions");
    queued.performActionForItemAtIndex(queued.indexOfItemWithTitle(&NSString::from_str("Remove")));
    assert!(
        matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,Action::RemoveQueued{id} if id=="next"))
    );
    state
        .state
        .apply(&ChatEvent::TurnFinished)
        .expect("completed turn");
    let checkpoint = state.state.sequence;
    state
        .state
        .apply(&ChatEvent::PromptSubmitted {
            parts: follow.clone(),
        })
        .expect("second prompt");
    panel.update(state);
    let manage = panel.actions_control().retain();
    let row_actions = objc2_app_kit::NSMenu::new(mtm);
    panel.row_menu(
        &row_actions,
        &panel.view,
        &chat,
        "History row",
        false,
        false,
    );
    assert!(
        row_actions
            .itemWithTitle(&NSString::from_str("Pin"))
            .is_some()
    );
    assert!(
        manage
            .menu()
            .expect("actions")
            .itemWithTitle(&NSString::from_str("Regenerate"))
            .is_none()
    );
    let mut cap = state.state.capabilities.clone();
    cap.fork = true;
    state
        .state
        .apply(&ChatEvent::Capabilities { capabilities: cap })
        .expect("fork negotiated");
    state.selected_pinned = true;
    state.selected_archived = true;
    state.history.clear();
    panel.update(state);
    let manage = manage.menu().expect("updated conversation menu");
    assert!(manage.itemWithTitle(&NSString::from_str("Unpin")).is_some());
    assert!(
        manage
            .itemWithTitle(&NSString::from_str("Unarchive"))
            .is_some()
    );
    let regenerate = manage
        .itemWithTitle(&NSString::from_str("Regenerate"))
        .expect("regenerate")
        .submenu()
        .expect("turns");
    let last = regenerate.numberOfItems() - 1;
    assert!(last >= 0);
    regenerate.performActionForItemAtIndex(last);
    assert!(
        matches!(calls.borrow().last(),Some(Intent::ForkAndSend(id,fork,original)) if *id==chat && fork.sequence==checkpoint && *original==follow)
    );
}

#[expect(
    unsafe_code,
    reason = "NSBitmapImageRep's native PNG exporter accepts an empty options dictionary"
)]
fn render(view: &NSView, file: &Path) {
    let bounds = view.bounds();
    let bitmap = view
        .bitmapImageRepForCachingDisplayInRect(bounds)
        .expect("window-backed native bitmap");
    view.cacheDisplayInRect_toBitmapImageRep(bounds, &bitmap);
    // SAFETY: PNG accepts an empty export-properties dictionary.
    let encoded = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .expect("PNG bytes");
    std::fs::create_dir_all(file.parent().expect("artifact directory"))
        .expect("create artifact directory");
    std::fs::write(file, encoded.to_vec()).expect("write captured AppKit panel");
}
