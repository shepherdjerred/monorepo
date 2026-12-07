use super::{install, with_shell};
use agent_chat_client::{ClientProfile, Intent, ReadingPosition, Update};
use agent_chat_protocol::ChatId;
use objc2::{DowncastTarget, MainThreadMarker, Message, rc::Retained};
use objc2_app_kit::{
    NSAccessibility, NSApplication, NSApplicationActivationPolicy, NSButton, NSTextField,
    NSTextView, NSView,
};
use objc2_foundation::{NSPoint, NSSize, NSString};
use std::{
    path::Path,
    sync::mpsc::Receiver,
    time::{Duration, Instant},
};

fn find<T: DowncastTarget>(view: &NSView, id: &str) -> Option<Retained<T>> {
    if view
        .accessibilityIdentifier()
        .is_some_and(|key| key.to_string() == id)
    {
        return view.retain().downcast().ok();
    }
    view.subviews().iter().find_map(|child| find(&child, id))
}

fn receive_until(rx: &Receiver<Update>, mut condition: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(12);
    while !condition() {
        let update = rx
            .recv_timeout(end.saturating_duration_since(Instant::now()))
            .expect("native client received expected update");
        with_shell(|s| s.apply(update));
    }
}

fn assert_reading(text: &NSTextView, saved: &agent_chat_client::SavedWindow, at: &str) {
    let ReadingPosition::Event {
        sequence,
        utf16_offset,
        ..
    } = saved.reading
    else {
        panic!("expected saved text anchor")
    };
    let scroll = text.enclosingScrollView().expect("transcript scroll");
    let first = text
        .characterIndexForInsertionAtPoint(NSPoint::new(
            text.textContainerOrigin().x + 6.,
            scroll.documentVisibleRect().origin.y + 1.,
        ))
        .min(text.string().length());
    let prefix = text.string().substringToIndex(first).to_string();
    let event = prefix
        .rsplit_once("Review item ")
        .and_then(|(_, tail)| tail.split('.').next())
        .and_then(|s| s.parse::<u64>().ok())
        .expect("visible event");
    assert!(
        event.abs_diff(sequence) <= 1,
        "{at}: expected event {sequence}, first visible {event}"
    );
    let row = text.string().rangeOfString(&NSString::from_str(&format!(
        "Session\nReview item {sequence}."
    )));
    assert_eq!(
        first,
        row.location + utf16_offset,
        "{at}: restore the same UTF-16 insertion point"
    );
}

pub fn child(phase: &str, root: &Path, output: Option<&Path>) {
    let mtm = MainThreadMarker::new().expect("macOS main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    let profile = ClientProfile::isolated(root).expect("isolated profile");
    let saved = profile.saved_window().expect("saved selection");
    let (tx, rx) = agent_chat_client::start_with_profile(profile.clone());
    let _delegate = install(mtm, &app, tx, Some(profile));
    let phase = phase.to_owned();
    let output = output.map(Path::to_owned);
    dispatch2::DispatchQueue::main().exec_async(move || {
        let success = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mtm = MainThreadMarker::new().expect("AppKit main queue");
            let app = NSApplication::sharedApplication(mtm);
            app.activate();
            with_shell(|s| {
                let w = &s.window;
                w.setContentSize(NSSize::new(1280., 720.));
                w.makeKeyAndOrderFront(None);
                let root = w.contentView().expect("window content");
                root.layoutSubtreeIfNeeded();
                s.layout_changed();
                let editor = find::<NSTextView>(&root, "chat.composer").expect("composer");
                let text = find::<NSTextView>(&root, "chat.transcript").expect("transcript");
                if phase == "save" {
                    assert!(saved.is_none());
                    receive_until(&rx, || w.subtitle().to_string() == "Fixture Mac");
                    s.dispatch(Intent::Select(ChatId("restore".into())));
                }
                let expected = if phase == "save" {
                    "Earlier host draft"
                } else {
                    "Keep this local draft across the update."
                };
                receive_until(&rx, || {
                    w.title().to_string() == "Review worker upgrade"
                        && text.string().to_string().contains("Review item 72.")
                        && editor.string().to_string() == expected
                });
                if let Some(saved) = &saved {
                    assert_reading(&text, saved, "restored conversation");
                }
                s.toggle_inspector();
                root.layoutSubtreeIfNeeded();
                let runtime =
                    find::<NSTextField>(&root, "chat.worker.status").expect("worker details");
                let upgrade =
                    find::<NSButton>(&root, "chat.worker.upgrade").expect("upgrade button");
                receive_until(&rx, || {
                    runtime.stringValue().to_string().contains("Worker 42") && upgrade.isEnabled()
                });
                if phase == "save" {
                    text.scrollRangeToVisible(
                        text.string()
                            .rangeOfString(&NSString::from_str("Review item 38.")),
                    );
                    editor.setString(&NSString::from_str(
                        "Keep this local draft across the update.",
                    ));
                    editor.didChangeText();
                } else {
                    let saved = saved.as_ref().expect("previous native window");
                    assert_reading(&text, saved, "after inspector opened");
                    assert!(upgrade.isEnabled());
                    #[expect(
                        unsafe_code,
                        reason = "perform the visible native control's installed target-action"
                    )]
                    // SAFETY: this NSButton owns its callback and accepts a nil sender.
                    unsafe {
                        upgrade.performClick(None);
                    }
                    let send = find::<NSButton>(&root, "chat.send").expect("send message");
                    receive_until(&rx, || {
                        runtime.stringValue().to_string().contains("Worker 43") && send.isEnabled()
                    });
                    assert!(upgrade.isHidden());
                }
                if let Some(dir) = output.as_ref() {
                    w.makeFirstResponder(Some(&editor));
                    super::smoke::capture_window(w, &dir.join(format!("worker-{phase}.png")));
                }
            });
            // This is the same NSApplication termination callback invoked by the updater.
            app.terminate(None);
        }));
        if success.is_err() {
            std::process::exit(101);
        }
    });
    app.run();
}
