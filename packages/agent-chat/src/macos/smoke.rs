//! Main-thread integration harness driven through AppKit's menus and table.
use super::{install, with_shell};
use agent_chat_client::{Intent, Update};
use agent_chat_protocol::{
    ActivityItem, ActivityKind, AttachmentRef, ChatEvent, ChatId, ChatState, ChatSummary,
    DecisionId, DecisionOption, HistoryEntry, HostInfo, PendingDecision, ProjectInfo, PromptPart,
    ProviderInfo, SessionCapabilities, SessionOption,
};
use objc2::{DowncastTarget, MainThreadMarker, MainThreadOnly, Message, rc::Retained};
use objc2_app_kit::*;
use objc2_foundation::{NSDictionary, NSIndexSet, NSSize, NSString};
use std::{path::Path, sync::mpsc};

fn find<T: DowncastTarget>(view: &NSView) -> Option<Retained<T>> {
    if let Ok(found) = view.retain().downcast::<T>() {
        return Some(found);
    }
    view.subviews().iter().find_map(|v| find(&v))
}
fn identified<T: DowncastTarget>(view: &NSView, id: &str) -> Option<Retained<T>> {
    if NSAccessibility::accessibilityIdentifier(view).is_some_and(|v| v.to_string() == id) {
        return view.retain().downcast().ok();
    }
    view.subviews().iter().find_map(|v| identified(&v, id))
}
fn activate(menu: &NSMenu, title: &str) {
    let i = menu.indexOfItemWithTitle(&NSString::from_str(title));
    assert!(i >= 0, "missing {title}");
    menu.performActionForItemAtIndex(i);
}

fn messages() -> ChatState {
    let mut state = ChatState::default();
    for event in [
        ChatEvent::Capabilities{capabilities:SessionCapabilities{
            commands:vec!["review".into()],attachments:vec!["text/plain".into(),"image/png".into()],steer:true,compact:true,fork:true,mcp:true,resumable:true,
            options:vec![
                SessionOption{category:Some("mode".into()),id:"mode".into(),label:"Mode".into(),value:"review".into(),choices:vec![DecisionOption{id:"review".into(),label:"Review".into()}]},
                SessionOption{category:Some("model".into()),id:"model".into(),label:"Model".into(),value:"standard".into(),choices:vec![DecisionOption{id:"standard".into(),label:"Standard".into()}]},
            ],
        }},
        ChatEvent::UserMessage {
            text: "Review the desktop and iPhone pairing flow.".into(),
        },
        ChatEvent::ProviderTurn{id:"pairing-turn".into()},
        ChatEvent::Activity{item:ActivityItem{id:"read".into(),kind:ActivityKind::Tool,title:"Read pairing.rs".into(),body:"Checked the single-use pairing code and certificate verification.".into(),status:"completed".into(),..Default::default()}},
        ChatEvent::Activity{item:ActivityItem{id:"plan".into(),kind:ActivityKind::Plan,title:"Pairing review".into(),body:"✓ Locate the desktop sharing flow\n✓ Trace the iPhone pairing request\n○ Check how an expired code is presented".into(),status:"in progress".into(),..Default::default()}},
        ChatEvent::Activity{item:ActivityItem{id:"reviewer".into(),kind:ActivityKind::Agent,title:"Review agent".into(),body:"Checked both ends of the pairing flow.\n\nThe desktop displays a single-use pairing code. The phone verifies the host certificate before sending it.\n\nReviewing the retry message for an expired code.".into(),status:"running".into(),actions:vec!["stop".into()],..Default::default()}},
        ChatEvent::Context{used:2450,capacity:Some(128000)},
        ChatEvent::AssistantDelta {
            text: "The desktop and phone agree on the pairing sequence. The desktop creates a single-use code, and the phone verifies the host certificate before it sends that code.\n\n### When a code expires\nThe phone keeps the host address, so the user only needs to replace the code. The current error message leaves that next step implicit.\n\nI’d put **Request a new code on your Mac** beside the code field and keep the rest of the form filled in.".into(),
        },
    ] {
        state.apply(&event).expect("ordered fixture");
    }
    state
}

fn approval() -> ChatEvent {
    ChatEvent::DecisionRequested {
        decision: PendingDecision {
            id: DecisionId("edit".into()),
            kind: agent_chat_protocol::RequestKind::ApproveAction,
            prompt: "Edit the project?".into(),
            options: vec![DecisionOption {
                id: "deny".into(),
                label: "Deny".into(),
            }],
            accepts_text: false,
            max_reply_chars: None,
        },
    }
}

fn host() -> HostInfo {
    HostInfo {
        name: "MacBook".into(),
        scratch_chats: false,
        projects: vec![ProjectInfo {
            id: "agent-chat".into(),
            name: "Agent Chat".into(),
        }],
        providers: vec![ProviderInfo {
            id: "fixture".into(),
            name: "Scripted ACP".into(),
            available: true,
            modes: vec!["default".into()],
            models: vec!["standard".into()],
        }],
    }
}

#[expect(
    unsafe_code,
    reason = "NSBitmapImageRep exports PNG with an empty options dictionary"
)]
fn verify_render(frame: &NSView) {
    frame.layoutSubtreeIfNeeded();
    let bounds = frame.bounds();
    assert!(
        bounds.size.width > 900. && bounds.size.height > 600.,
        "window bounds {bounds:?}"
    );
    let bitmap = frame
        .bitmapImageRepForCachingDisplayInRect(bounds)
        .expect("window bitmap");
    frame.cacheDisplayInRect_toBitmapImageRep(bounds, &bitmap);
    // SAFETY: The PNG exporter accepts an empty options dictionary.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .expect("encoded window");
    assert!(png.len() > 10_000, "window frame has visible content");
}

/// Export the AppKit view tree directly on a headless or locked desktop.
#[expect(
    unsafe_code,
    reason = "PNG bitmap encoding uses an empty AppKit property dictionary"
)]
fn export_view(window: &NSWindow, file: &Path) {
    let view = window.contentView().expect("fixture content");
    view.layoutSubtreeIfNeeded();
    window.display();
    window
        .effectiveAppearance()
        .performAsCurrentDrawingAppearance(&block2::StackBlock::new(|| {
            let bounds = view.bounds();
            let bitmap = view
                .bitmapImageRepForCachingDisplayInRect(bounds)
                .expect("fixture bitmap");
            view.cacheDisplayInRect_toBitmapImageRep(bounds, &bitmap);
            let backdrop = NSColor::windowBackgroundColor();
            let opaque = NSImage::imageWithSize_flipped_drawingHandler(
                bounds.size,
                false,
                &block2::RcBlock::new(move |rect| {
                    backdrop.setFill();
                    NSRectFill(rect);
                    // SAFETY: the source rect is within the cached image and no drawing hints are passed.
                    objc2::runtime::Bool::new(unsafe {
                        bitmap.drawInRect_fromRect_operation_fraction_respectFlipped_hints(
                            bounds,
                            bounds,
                            NSCompositingOperation::SourceOver,
                            1.,
                            true,
                            None,
                        )
                    })
                }),
            );
            let bitmap = NSBitmapImageRep::imageRepWithData(
                &opaque
                    .TIFFRepresentation()
                    .expect("rendered window background"),
            )
            .expect("opaque snapshot");
            // SAFETY: NSBitmapImageRep's PNG encoder accepts an empty options dictionary.
            let png = unsafe {
                bitmap.representationUsingType_properties(
                    NSBitmapImageFileType::PNG,
                    &NSDictionary::new(),
                )
            }
            .expect("PNG");
            std::fs::write(file, png.to_vec()).expect("write native rendering");
        }));
}

pub(super) fn capture_window(window: &NSWindow, file: &Path) {
    // Let AppKit commit this window's appearance and layout to the WindowServer.
    window.display();
    objc2_foundation::NSRunLoop::mainRunLoop().runUntilDate(
        &objc2_foundation::NSDate::dateWithTimeIntervalSinceNow(0.20),
    );
    let status = std::process::Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o", "-l", &window.windowNumber().to_string()])
        .arg(file)
        .status()
        .expect("capture fixture window");
    assert!(status.success(), "window capture failed");
}

#[expect(
    unsafe_code,
    reason = "install a main-queue observer for the AppKit launch notification"
)]
pub fn verify() {
    let mtm = MainThreadMarker::new().expect("AppKit harness owns main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    let (tx, rx) = mpsc::channel();
    let _delegate = install(mtm, &app, tx, None);
    let rx = std::sync::Mutex::new(Some(rx));
    let observer = block2::RcBlock::new(
        move |_: std::ptr::NonNull<objc2_foundation::NSNotification>| {
            let Some(rx) = rx.lock().expect("launch observer").take() else {
                return;
            };
            // Let every launch observer, including the application delegate, finish.
            dispatch2::DispatchQueue::main().exec_async(move || {
                let result = std::panic::catch_unwind(|| inspect(rx));
                std::process::exit(if result.is_ok() { 0 } else { 101 });
            });
        },
    );
    // SAFETY: This Send block observes NSApplication on its main NSOperationQueue;
    // neither the notification nor an AppKit object leaves that queue.
    let _token = unsafe {
        objc2_foundation::NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSApplicationDidFinishLaunchingNotification),
                Some(&app),
                Some(&objc2_foundation::NSOperationQueue::mainQueue()),
                &observer,
            )
    };
    let deadline = std::time::Duration::from_secs(15)
        .try_into()
        .expect("short deadline");
    dispatch2::DispatchQueue::main()
        .after(deadline, || {
            eprintln!("AppKit did not deliver applicationDidFinishLaunching");
            std::process::exit(101);
        })
        .expect("queue launch watchdog");
    app.run();
    panic!("AppKit terminated before the native window was verified");
}

fn inspect(rx: mpsc::Receiver<Intent>) {
    let mtm = MainThreadMarker::new().expect("application launch arrived on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    let output = std::env::args_os()
        .skip_while(|arg| arg != "--screenshots")
        .nth(1);
    let renders = std::env::args_os()
        .skip_while(|arg| arg != "--render-attention")
        .nth(1);
    with_shell(|s| {
        let window = &s.window;
        assert!(
            window.isVisible(),
            "application delegate presents the window"
        );
        assert!(window.windowController().is_some());
        let split = window
            .contentViewController()
            .expect("content controller")
            .downcast::<NSSplitViewController>()
            .expect("native split view controller");
        let items = split.splitViewItems();
        assert_eq!(items.len(), 3);
        let inspector = items.objectAtIndex(2);
        assert!(inspector.isCollapsed(), "chat opens in reading mode");
        assert!(
            window
                .toolbar()
                .expect("toolbar")
                .items()
                .iter()
                .any(|i| i.label().to_string() == "New Chat")
        );
        let root = window.contentView().expect("workspace content");
        #[expect(
            unsafe_code,
            reason = "borrow the window-owned frame for a native capture"
        )]
        // SAFETY: The window and attached content view are retained on the main thread.
        let frame = unsafe { root.superview() }.expect("window chrome");
        let table = identified::<NSTableView>(&root, "sidebar.chats").expect("sidebar table");
        assert_eq!(
            NSAccessibility::accessibilityLabel(&*table)
                .expect("table label")
                .to_string(),
            "Chats"
        );
        assert_eq!(
            table
                .accessibilityRole()
                .expect("sidebar AX role")
                .to_string(),
            "AXTable"
        );
        let menu = app
            .mainMenu()
            .expect("main menu")
            .itemWithTitle(&NSString::from_str("File"))
            .expect("File menu")
            .submenu()
            .expect("File commands");
        let menu_index = menu.indexOfItemWithTitle(&NSString::from_str("New Chat…"));
        assert!(menu_index >= 0);
        assert_eq!(
            menu.itemAtIndex(menu_index)
                .expect("new chat action")
                .keyEquivalent()
                .to_string(),
            "n"
        );
        s.apply(Update::Hosts(vec!["This computer".into()]));
        s.apply(Update::Connected {
            index: 0,
            local: true,
            host: host(),
        });
        let state = messages();
        let chat = ChatSummary {
            id: ChatId("window-proof".into()),
            title: "Review the pairing flow".into(),
            project_id: "agent-chat".into(),
            provider_id: "fixture".into(),
            status: state.status.clone(),
        };
        s.apply(Update::Chats(vec![chat.clone()]));
        assert_eq!(table.numberOfRows(), 1);
        table.selectRowIndexes_byExtendingSelection(&NSIndexSet::indexSetWithIndex(0), false);
        assert!(matches!(rx.try_recv(),Ok(Intent::Select(id)) if id == chat.id));
        s.apply(Update::Open(chat.clone()));
        s.apply(Update::Transcript(state.into()));
        s.apply(Update::Finished);
        let history = vec![
            HistoryEntry {
                chat: chat.clone(),
                updated_at: 2,
                pinned: true,
                archived: false,
                unread: false,
                snippet: "Review the desktop and iPhone pairing flow.".into(),
                sequence: 2,
            },
            HistoryEntry {
                chat: ChatSummary {
                    id: ChatId("second".into()),
                    title: "Check agent adapters".into(),
                    status: agent_chat_protocol::TurnStatus::Idle,
                    ..chat.clone()
                },
                updated_at: 1,
                pinned: false,
                archived: false,
                unread: true,
                snippet: String::new(),
                sequence: 1,
            },
        ];
        s.apply(Update::History {
            entries: history.clone(),
            more: true,
        });
        verify_callbacks(s, &root, &chat.id, &rx);
        s.apply(Update::History {
            entries: history,
            more: false,
        });
        s.focus_sidebar();
        assert_eq!(table.selectedRow(), 0);
        assert_eq!(window.title().to_string(), "Review the pairing flow");
        assert_eq!(window.subtitle().to_string(), "Agent Chat · Ready");
        window.setContentSize(NSSize::new(680., 440.));
        frame.layoutSubtreeIfNeeded();
        s.layout_changed();
        frame.layoutSubtreeIfNeeded();
        assert!(
            (window.contentRectForFrameRect(window.frame()).size.width - 680.).abs() < 1.,
            "compact window expands unexpectedly: {:?}",
            window.frame()
        );
        window.setContentSize(NSSize::new(1020., 680.));
        frame.layoutSubtreeIfNeeded();
        s.layout_changed();
        frame.layoutSubtreeIfNeeded();
        let editor = identified::<NSTextView>(&root, "chat.transcript").expect("native transcript");
        assert!(
            editor.frame().size.width > 560.,
            "conversation uses the full detail column"
        );
        let composer = identified::<NSTextView>(&root, "chat.composer").expect("draft editor");
        let settings =
            identified::<NSButton>(&root, "chat.model").expect("model and effort settings");
        assert!(
            NSAccessibility::accessibilityLabel(&*settings)
                .is_some_and(|label| label.to_string().contains("Standard"))
        );
        app.activate();
        window.makeKeyAndOrderFront(None);
        window.makeFirstResponder(Some(&composer));
        composer.setString(&NSString::from_str(
            "Keep the host address filled in.\nShow me the wording for the expired code.",
        ));
        composer.didChangeText();
        let draft = composer.string();
        let caret = composer.selectedRange();
        for (theme, system_name) in [
            ("light", "NSAppearanceNameAqua"),
            ("dark", "NSAppearanceNameDarkAqua"),
            ("agents", "NSAppearanceNameAqua"),
            ("approval", "NSAppearanceNameAqua"),
        ] {
            if theme == "agents" {
                window.setContentSize(NSSize::new(1440., 900.));
                frame.layoutSubtreeIfNeeded();
                assert!(
                    editor.frame().size.width <= 681.,
                    "reading measure on a wide Mac"
                );
                s.toggle_inspector();
                frame.layoutSubtreeIfNeeded();
                assert!(!inspector.isCollapsed(), "inspector opens alongside chat");
                let tabs = identified::<NSSegmentedControl>(&root, "chat.sections")
                    .expect("inspector sections");
                tabs.setSelectedSegment(1);
                fire(&tabs);
                assert!(editor.visibleRect().size.width >= 470.);
                let detail =
                    identified::<NSTextView>(&root, "chat.activity.detail").expect("agent detail");
                assert!(detail.string().to_string().contains("expired code"));
            }
            if theme == "approval" {
                s.toggle_inspector();
                window.setContentSize(NSSize::new(1020., 680.));
                let mut state = messages();
                state.apply(&approval()).expect("request approval");
                s.apply(Update::Transcript(state.into()));
            }
            assert_eq!(composer.string(), draft);
            assert_eq!(composer.selectedRange(), caret);
            let appearance = NSAppearance::appearanceNamed(&NSString::from_str(system_name))
                .expect("standard appearance");
            app.setAppearance(Some(&appearance));
            window.setAppearance(Some(&appearance));
            window.display();
            appearance.performAsCurrentDrawingAppearance(&block2::StackBlock::new(|| {
                verify_render(&frame)
            }));
            if let Some(dir) = &output {
                let path = Path::new(dir).join(format!("macos-{theme}.png"));
                capture_window(window, &path);
            }
        }
        let contrast = NSAppearance::appearanceNamed(&NSString::from_str(
            "NSAppearanceNameAccessibilityHighContrastAqua",
        ))
        .expect("system high contrast appearance");
        window.setAppearance(Some(&contrast));
        window.setContentSize(NSSize::new(680., 440.));
        frame.layoutSubtreeIfNeeded();
        s.layout_changed();
        frame.layoutSubtreeIfNeeded();
        assert!(
            (window.contentRectForFrameRect(window.frame()).size.width - 680.).abs() < 1.,
            "compact approval layout expands unexpectedly: {:?}",
            window.frame()
        );
        let review =
            identified::<NSButton>(&root, "chat.reviewRequest").expect("approval navigation");
        assert!(NSAccessibility::accessibilityLabel(&*review).is_some());
        if let Some(dir) = &output {
            capture_window(window, &Path::new(dir).join("macos-compact-contrast.png"));
        }
        s.toggle_inspector();
        frame.layoutSubtreeIfNeeded();
        assert!(
            inspector.isCollapsed(),
            "compact inspection keeps the split pane collapsed"
        );
        let compact_inspector = app
            .windows()
            .iter()
            .find(|candidate| {
                candidate.windowNumber() != window.windowNumber()
                    && candidate.isVisible()
                    && candidate.contentView().is_some_and(|view| {
                        identified::<NSSegmentedControl>(&view, "chat.sections").is_some()
                    })
            })
            .expect("compact inspector is in its own popover window");
        assert_eq!(composer.string(), draft);
        s.toggle_inspector();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while compact_inspector.isVisible() && std::time::Instant::now() < deadline {
            objc2_foundation::NSRunLoop::mainRunLoop().runUntilDate(
                &objc2_foundation::NSDate::dateWithTimeIntervalSinceNow(0.01),
            );
        }
        assert!(
            !compact_inspector.isVisible(),
            "compact inspector dismisses"
        );
        window.setContentSize(NSSize::new(1200., 680.));
        frame.layoutSubtreeIfNeeded();
        s.layout_changed();
        let mut long = messages();
        long.apply(&ChatEvent::AssistantDelta {
            text: "\n\nThe phone verifies the certificate before sending its pairing code. Keep the host address when requesting a replacement code. 🦀".repeat(120),
        }).expect("long Unicode response");
        s.apply(Update::Transcript(long.into()));
        frame.layoutSubtreeIfNeeded();
        editor.scrollRangeToVisible(objc2_foundation::NSRange::new(6000, 0));
        let top = || {
            let visible = editor.visibleRect();
            editor.characterIndexForInsertionAtPoint(objc2_foundation::NSPoint::new(
                editor.textContainerOrigin().x + 6.,
                visible.origin.y + 2.,
            ))
        };
        let reading_position = top();
        window.makeFirstResponder(Some(&composer));
        assert!(
            inspector.isCollapsed(),
            "inspector reopened during the resize to {:?}",
            frame.frame()
        );
        s.toggle_inspector();
        frame.layoutSubtreeIfNeeded();
        assert!(
            !inspector.isCollapsed(),
            "inspector did not dock in {:?}, sidebar {:?}, chat {:?}",
            root.frame(),
            table.frame(),
            editor.frame()
        );
        assert!(
            top().abs_diff(reading_position) < 140,
            "inspecting moved the reader from {reading_position} to {}",
            top()
        );
        s.toggle_inspector();
        frame.layoutSubtreeIfNeeded();
        assert!(top().abs_diff(reading_position) < 140);
        let responder: &NSResponder = &composer;
        assert_eq!(window.firstResponder().as_deref(), Some(responder));
        assert_eq!(composer.string(), draft);
        let attention_dir = renders.as_deref().or(output.as_deref()).map(Path::new);
        verify_inbox(s, &root, &chat, &rx, attention_dir, renders.is_some());
        verify_changes(s, &root, attention_dir, renders.is_some());
        menu.performActionForItemAtIndex(menu_index);
        let sheet = window
            .attachedSheet()
            .expect("File > New Chat presents its sheet");
        assert_eq!(sheet.title().to_string(), "New Chat");
        assert!(find::<NSPopUpButton>(&sheet.contentView().expect("sheet controls")).is_some());
        s.hosts();
        assert_eq!(
            window.sheets().len(),
            1,
            "commands cannot stack competing setup sheets"
        );
        window.endSheet(&sheet);
        window.orderOut(None);
    });
}

#[expect(
    unsafe_code,
    reason = "exercise the installed TextKit link delegate at its real character offset"
)]
fn verify_changes(s: &super::shell::Shell, root: &NSView, dir: Option<&Path>, render: bool) {
    s.apply(Update::Closed);
    s.apply(Update::Open(ChatSummary {
        id: ChatId("patch-fixture".into()),
        title: "Review the pairing text".into(),
        project_id: "agent-chat".into(),
        provider_id: "fixture".into(),
        status: agent_chat_protocol::TurnStatus::Idle,
    }));
    let mut state = messages();
    let first = "diff --git a/messages.rs b/messages.rs\n--- a/messages.rs\n+++ b/messages.rs\n@@ -1 +1 @@\n-Status::Expired\n+Status::RequestNewCode\n";
    let second = "diff --git a/pairing.rs b/pairing.rs\n--- a/pairing.rs\n+++ b/pairing.rs\n@@ -3 +3 @@\n-return Err(EXPIRED);\n+return Err(REQUEST_NEW_CODE);\n";
    let mut item = ActivityItem {
        id: "changes".into(),
        kind: ActivityKind::Tool,
        title: "Turn changes".into(),
        status: "completed".into(),
        turn_id: Some("pairing-turn".into()),
        turn_patch: Some(format!("{first}{second}")),
        ..Default::default()
    };
    state
        .apply(&ChatEvent::Activity { item: item.clone() })
        .expect("turn changes");
    let seq = state.sequence;
    s.apply(Update::Transcript(state.clone().into()));
    let transcript = identified::<NSTextView>(root, "chat.transcript").expect("transcript");
    let offset = transcript
        .string()
        .rangeOfString(&NSString::from_str("Turn changes"))
        .location;
    assert!(
        offset < transcript.string().length(),
        "visible native turn diff disclosure"
    );
    let link = objc2_foundation::NSURL::URLWithString(&NSString::from_str(&format!(
        "agentchat-activity:{seq}"
    )))
    .expect("fixture link");
    // SAFETY: this URL and index are produced by the current transcript.
    unsafe {
        transcript.clickedOnLink_atIndex(&link, offset);
    }
    let files = identified::<NSPopUpButton>(root, "chat.changes.files").expect("changed files");
    assert_eq!(files.numberOfItems(), 2);
    assert!(!files.isHidden());
    files.selectItemAtIndex(1);
    fire(&files);
    let text = identified::<NSTextView>(root, "chat.activity.detail").expect("selectable patch");
    assert!(text.isSelectable() && !text.isEditable());
    assert_eq!(text.string().to_string(), second);
    if let Some(dir) = dir {
        s.window
            .contentView()
            .expect("window")
            .layoutSubtreeIfNeeded();
        let path = dir.join("macos-turn-changes.png");
        if render {
            export_view(&s.window, &path);
        } else {
            capture_window(&s.window, &path);
        }
    }
    item.turn_patch = Some(first.into());
    state
        .apply(&ChatEvent::Activity { item })
        .expect("replacement cumulative patch");
    s.apply(Update::Transcript(state.into()));
    assert_eq!(files.numberOfItems(), 1);
    assert_eq!(text.string().to_string(), first);
    s.toggle_inspector();
}

fn verify_inbox(
    s: &super::shell::Shell,
    root: &NSView,
    chat: &ChatSummary,
    rx: &mpsc::Receiver<Intent>,
    dir: Option<&Path>,
    render: bool,
) {
    use agent_chat_client::{AttentionSource, HostIdentity};
    use agent_chat_protocol::{ChatAttention, RequestKind, WorkState};
    let local = AttentionSource {
        name: "MacBook".into(),
        identity: HostIdentity::Local {
            certificate_sha256: "fixture-a".into(),
        },
        generation: 1,
    };
    let other = AttentionSource {
        name: "Build Mac".into(),
        identity: HostIdentity::Paired {
            certificate_sha256: "fixture-b".into(),
            url: "https://fixture.invalid".into(),
        },
        generation: 2,
    };
    let pending = ChatAttention {
        chat: chat.clone(),
        project: "Agent Chat".into(),
        agent: "Claude Code".into(),
        state: WorkState::WaitingForYou,
        request: Some(RequestKind::ApproveCommand),
        reason: "Run the native acceptance tests for the pairing flow?".into(),
        sequence: 15,
        children: 1,
        commands: 0,
    };
    let mut recovery = ChatAttention {
        state: WorkState::NeedsRecovery,
        reason: "The provider disconnected before confirming the build command.".into(),
        sequence: 26,
        agent: "Codex".into(),
        request: None,
        ..pending.clone()
    };
    recovery.chat.title = "Verify the release build".into();
    s.apply(Update::AttentionSources(vec![local.clone(), other.clone()]));
    let now = Some(std::time::SystemTime::now());
    s.apply(Update::Attention {
        source: local.clone(),
        last_seen: now,
        result: Ok(vec![pending]),
    });
    s.apply(Update::Attention {
        source: other.clone(),
        last_seen: now,
        result: Ok(vec![recovery]),
    });
    let app = NSApplication::sharedApplication(s.window.mtm());
    let view_menu = app
        .mainMenu()
        .and_then(|m| m.itemWithTitle(&NSString::from_str("View")))
        .and_then(|i| i.submenu())
        .expect("View menu");
    let inbox_item = view_menu
        .itemWithTitle(&NSString::from_str("Needs You"))
        .expect("inbox keyboard shortcut");
    assert_eq!(inbox_item.keyEquivalent().to_string(), "2");
    activate(&view_menu, "Needs You");
    let table = identified::<NSTableView>(root, "inbox.requests").expect("native attention table");
    assert_eq!(table.numberOfRows(), 2);
    assert_eq!(
        s.window.firstResponder().as_deref(),
        Some(&*table as &NSResponder)
    );
    table.selectRowIndexes_byExtendingSelection(&NSIndexSet::indexSetWithIndex(1), false);
    if let Some(dir) = dir {
        s.window
            .contentView()
            .expect("window")
            .layoutSubtreeIfNeeded();
        let path = dir.join("macos-needs-you.png");
        if render {
            export_view(&s.window, &path);
        } else {
            capture_window(&s.window, &path);
        }
    }
    s.open_inbox_row();
    assert!(
        rx.try_iter()
            .any(|i| matches!(i,Intent::OpenAttention(h,c,26) if h==other.identity&&c==chat.id))
    );
    s.apply(Update::Finished);
    s.apply(Update::Attention {
        source: local,
        last_seen: now,
        result: Ok(vec![]),
    });
    assert_eq!(table.numberOfRows(), 1);
    s.apply(Update::Attention {
        source: other,
        last_seen: now,
        result: Ok(vec![]),
    });
    assert_eq!(table.numberOfRows(), 0);
    s.show_inbox(false);
}

#[expect(
    unsafe_code,
    reason = "use the target and selector attached to the live control"
)]
fn fire(control: &NSControl) {
    // SAFETY: The selector and its matching target belong to this control.
    unsafe {
        control.sendAction_to(control.action(), control.target().as_deref());
    }
}

fn verify_callbacks(
    s: &super::shell::Shell,
    root: &NSView,
    chat: &ChatId,
    rx: &mpsc::Receiver<Intent>,
) {
    let search = find::<NSSearchField>(root).expect("history field");
    search.setStringValue(&NSString::from_str("pair"));
    fire(&search);
    assert!(
        rx.try_iter()
            .any(|intent| matches!(intent,Intent::Search(q) if q.query=="pair"))
    );
    search.setStringValue(&NSString::from_str(""));
    fire(&search);
    let composer = identified::<NSTextView>(root, "chat.composer").expect("native composer");
    let at_end = |value: &str| {
        let value = NSString::from_str(value);
        composer.setString(&value);
        composer.setSelectedRange(objc2_foundation::NSRange::new(value.length(), 0));
        composer.didChangeText();
    };
    at_end("Check @src/l");
    assert!(
        rx.try_iter()
            .any(|intent| matches!(intent,Intent::Files(id,q) if id==*chat && q=="src/l"))
    );
    s.apply(Update::Files {
        chat: chat.clone(),
        query: "src/l".into(),
        paths: vec!["src/lib.rs".into()],
    });
    #[expect(
        unsafe_code,
        reason = "insertTab: is a documented native text editor action"
    )]
    // SAFETY: the destination is a live NSTextView and implements this editing command.
    unsafe {
        NSTextInputClient::doCommandBySelector(&*composer, objc2::sel!(insertTab:));
    }
    assert!(rx.try_iter().any(|intent|matches!(intent,Intent::SaveDraft(id,d) if id==*chat && d.text=="Check " && matches!(d.parts.as_slice(),[PromptPart::Resource{path}] if path=="src/lib.rs"))));
    s.apply(Update::Finished);
    let insert = identified::<NSPopUpButton>(root, "chat.insert").expect("attachment menu");
    activate(&insert.menu().expect("attachments"), "Remove src/lib.rs");
    let bytes = b"Pairing review fixture";
    let file = AttachmentRef {
        id: "proof".into(),
        name: "review.txt".into(),
        mime: "text/plain".into(),
        size: bytes.len() as u64,
    };
    s.apply(Update::Uploaded {
        chat: chat.clone(),
        file: file.clone(),
    });
    activate(&insert.menu().expect("attachments"), "Preview review.txt");
    assert!(
        rx.try_iter()
            .any(|intent| matches!(intent,Intent::Preview(id,f) if id==*chat && f==file))
    );
    s.apply(Update::Preview {
        chat: chat.clone(),
        file,
        bytes: bytes.to_vec(),
    });
    let sheet = s.window.attachedSheet().expect("file preview sheet");
    let text =
        find::<NSTextView>(&sheet.contentView().expect("sheet contents")).expect("text preview");
    assert_eq!(text.string().to_string(), "Pairing review fixture");
    s.window.endSheet(&sheet);
    s.apply(Update::Finished);
    activate(&insert.menu().expect("attachments"), "Remove review.txt");
    at_end("");
    assert!(rx.try_iter().any(|intent|matches!(intent,Intent::SaveDraft(id,d) if id==*chat && d.parts.is_empty() && d.text.is_empty())));
    s.apply(Update::Finished);
}
