use super::*;
use agent_chat_protocol::{
    ChatState, ControlAction, ProviderUsage, SessionCapabilities, SessionOption, UsageStatus,
    UsageWindow,
};
use objc2_app_kit::{NSControl, NSSlider};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn settings() -> Vec<SessionOption> {
    [
        (
            "model",
            "Model",
            "gpt",
            vec![("gpt", "GPT-5.6"), ("mini", "GPT-5.6 mini")],
        ),
        (
            "effort",
            "Reasoning effort",
            "medium",
            vec![("low", "Low"), ("medium", "Medium"), ("high", "High")],
        ),
        (
            "mode",
            "Mode",
            "plan",
            vec![("plan", "Plan"), ("agent", "Agent")],
        ),
    ]
    .into_iter()
    .map(|(id, label, value, choices)| SessionOption {
        category: Some(id.into()),
        id: id.into(),
        label: label.into(),
        value: value.into(),
        choices: choices
            .into_iter()
            .map(|(id, label)| DecisionOption {
                id: id.into(),
                label: label.into(),
            })
            .collect(),
    })
    .collect()
}

fn usage() -> ProviderUsage {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("wall clock")
        .as_secs();
    ProviderUsage {
        provider_id: "codex".into(),
        observed_at: Some(now),
        status: UsageStatus::Current,
        message: None,
        windows: vec![
            UsageWindow {
                id: "short".into(),
                label: "5-hour limit".into(),
                used_percent: Some(24.),
                resets_at: Some(now + 3600),
                ..Default::default()
            },
            UsageWindow {
                id: "week".into(),
                label: "Weekly limit".into(),
                used_percent: Some(61.),
                resets_at: Some(now + 86400),
                ..Default::default()
            },
        ],
    }
}

fn fields(view: &NSView) -> Vec<String> {
    let mut result = Vec::new();
    if let Some(field) = view.downcast_ref::<NSTextField>() {
        result.push(field.stringValue().to_string());
    }
    for child in view.subviews() {
        result.extend(fields(&child));
    }
    result
}
#[expect(
    unsafe_code,
    reason = "the test exercises the installed AppKit target/action on its own main-thread control"
)]
fn fire(control: &NSControl) {
    // SAFETY: Both values are obtained from the same live control.
    unsafe {
        control.sendAction_to(control.action(), control.target().as_deref());
    }
}
fn sent(calls: &Rc<RefCell<Vec<Intent>>>, option: &str, expected: &str) -> bool {
    matches!(calls.borrow().last(),Some(Intent::Command(_,cmd)) if matches!(&cmd.action,
        Action::Control{control:ControlAction::SetOption{id,value}} if id==option && value==expected))
}
fn settle(test: impl Fn() -> bool) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while !test() && std::time::Instant::now() < deadline {
        objc2_foundation::NSRunLoop::currentRunLoop().runUntilDate(
            &objc2_foundation::NSDate::dateWithTimeIntervalSinceNow(0.01),
        );
    }
    assert!(test(), "AppKit did not settle the popover transition");
}
#[expect(
    unsafe_code,
    reason = "observe a notification from the test popover during its main-thread native transition"
)]
fn show(popover: &objc2_app_kit::NSPopover, button: &NSButton) {
    let observed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reported = observed.clone();
    let note = block2::RcBlock::new(
        move |_: std::ptr::NonNull<objc2_foundation::NSNotification>| {
            reported.store(true, std::sync::atomic::Ordering::Release);
        },
    );
    let center = objc2_foundation::NSNotificationCenter::defaultCenter();
    // SAFETY: observer closure captures only an atomic, and observes the retained fixture popover on the main queue.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(objc2_app_kit::NSPopoverDidShowNotification),
            Some(popover),
            Some(&objc2_foundation::NSOperationQueue::mainQueue()),
            &note,
        )
    };
    // SAFETY: activate the retained button's existing target and its standard action.
    unsafe {
        button.performClick(None);
    }
    settle(|| observed.load(std::sync::atomic::Ordering::Acquire));
    // SAFETY: unregister exactly the token created by the fixture.
    unsafe {
        center.removeObserver((*token).as_ref());
    }
}
#[expect(
    unsafe_code,
    reason = "AppKit renders the fixture's own bitmap and encodes it as PNG"
)]
fn photo(view: &NSView, theme: &str, name: &str) {
    use objc2_app_kit::{NSCompositingOperation, NSImage, NSRectFill};
    let Some(dir) = std::env::args_os()
        .skip_while(|arg| arg != "--composer-screenshots")
        .nth(1)
    else {
        return;
    };
    view.layoutSubtreeIfNeeded();
    let file = Path::new(&dir).join(format!("{name}-{theme}.png"));
    view.effectiveAppearance()
        .performAsCurrentDrawingAppearance(&block2::StackBlock::new(|| {
            let bounds = view.bounds();
            let image = view
                .bitmapImageRepForCachingDisplayInRect(bounds)
                .expect("AppKit screenshot bitmap");
            view.cacheDisplayInRect_toBitmapImageRep(bounds, &image);
            let margin = 12.;
            let size = NSSize::new(
                bounds.size.width + margin * 2.,
                bounds.size.height + margin * 2.,
            );
            let target = NSRect::new(NSPoint::new(margin, margin), bounds.size);
            let background = NSColor::windowBackgroundColor();
            let opaque = NSImage::imageWithSize_flipped_drawingHandler(
                size,
                false,
                &block2::RcBlock::new(move |rect| {
                    background.setFill();
                    NSRectFill(rect);
                    // SAFETY: draw only the freshly captured bounds with no optional drawing hints.
                    objc2::runtime::Bool::new(unsafe {
                        image.drawInRect_fromRect_operation_fraction_respectFlipped_hints(
                            target,
                            bounds,
                            NSCompositingOperation::SourceOver,
                            1.,
                            true,
                            None,
                        )
                    })
                }),
            );
            let rendered = objc2_app_kit::NSBitmapImageRep::imageRepWithData(
                &opaque.TIFFRepresentation().expect("opaque fixture"),
            )
            .expect("PNG source");
            // SAFETY: these options are an empty AppKit property dictionary valid for PNG encoding.
            let bytes = unsafe {
                rendered.representationUsingType_properties(
                    NSBitmapImageFileType::PNG,
                    &NSDictionary::new(),
                )
            }
            .expect("PNG");
            std::fs::create_dir_all(file.parent().expect("evidence directory"))
                .expect("create directory");
            std::fs::write(&file, bytes.to_vec()).expect("write screenshot");
        }));
}

#[expect(
    unsafe_code,
    reason = "AppKit test inspects retained parents and activates actual main-thread controls"
)]
pub(super) fn verify(
    window: &NSWindow,
    backdrop: &NSBox,
    parent: &NSView,
    panel: &mut ChatPanel,
    calls: &Rc<RefCell<Vec<Intent>>>,
) {
    let mut state = fixture();
    let host = state.host_identity.clone().expect("selected host");
    let editor = find::<NSTextView>(parent, "chat.composer").expect("composer");
    let saved_size = window.contentView().expect("content").frame().size;
    // The attached popovers and keyboard controls need an ordered fixture window.
    let application = NSApplication::sharedApplication(window.mtm());
    application.setActivationPolicy(objc2_app_kit::NSApplicationActivationPolicy::Accessory);
    application.finishLaunching();
    application.activate();
    window.makeKeyAndOrderFront(None);
    let footer = find::<NSView>(parent, "chat.composer.footer").expect("composer footer");
    // SAFETY: the footer is retained as an arranged child in the outer composer.
    let area = unsafe { footer.superview() }.expect("composer and footer inside one view");
    let model = find::<NSButton>(parent, "chat.model").expect("model button");
    let quota = find::<NSButton>(parent, "chat.usage").expect("usage button");
    let mode = find::<NSPopUpButton>(parent, "chat.mode").expect("mode menu");
    for (theme, appearance) in [
        ("light", "NSAppearanceNameAqua"),
        ("dark", "NSAppearanceNameDarkAqua"),
    ] {
        let appearance = NSAppearance::appearanceNamed(&NSString::from_str(appearance))
            .expect("macOS appearance");
        window.setAppearance(Some(&appearance));
        backdrop.setFillColor(&NSColor::windowBackgroundColor());
        let chat = ChatId(format!("footer-{theme}"));
        state.selected.as_mut().expect("selected chat").id = chat.clone();
        state.state = ChatState::default();
        state
            .state
            .apply(&ChatEvent::Capabilities {
                capabilities: SessionCapabilities {
                    options: settings(),
                    attachments: vec!["application/pdf".into()],
                    steer: true,
                    compact: true,
                    ..Default::default()
                },
            })
            .expect("session options");
        state.usage = Some(usage());
        state.worker = Some(agent_chat_protocol::WorkerStatus {
            chat_id: chat.clone(),
            coordinator_build: "43".into(),
            worker_build: Some("43".into()),
            available_build: "43".into(),
            running: true,
            upgrade_available: false,
            can_upgrade: false,
            targeted_stop: true,
        });
        panel.update(&state);
        window.setContentSize(NSSize::new(800., 560.));
        panel.adjust_measure(800.);
        parent.layoutSubtreeIfNeeded();
        assert!(!footer.isHiddenOrHasHiddenAncestor());
        let composer_width = area.frame().size.width;
        assert!(
            (580.0..=760.0).contains(&composer_width),
            "desktop composer is {composer_width} points wide"
        );
        assert_eq!(
            find::<NSTextField>(parent, "chat.project")
                .expect("project context")
                .stringValue()
                .to_string(),
            "Agent Chat"
        );
        assert!(
            model
                .accessibilityLabel()
                .is_some_and(|s| s.to_string().contains("GPT-5.6"))
        );
        assert!(
            quota
                .accessibilityLabel()
                .is_some_and(|s| s.to_string().contains("usage"))
        );
        photo(&area, theme, "empty");
        let draft = "Review the pairing flow.\nKeep the existing desktop and iPhone behavior.";
        editor.setString(&NSString::from_str(draft));
        editor.didChangeText();
        panel.uploaded(
            &chat,
            &agent_chat_protocol::AttachmentRef {
                id: "fixture-pdf".into(),
                name: "Pairing notes.pdf".into(),
                mime: "application/pdf".into(),
                size: 1024,
            },
        );
        panel.update(&state);
        parent.layoutSubtreeIfNeeded();
        photo(&area, theme, "multiline-attachment");
        assert!(window.makeFirstResponder(Some(&editor)));
        show(panel.model_popover(), &model);
        let popup = panel.model_popover();
        assert!(popup.isShown(), "the model button opened a native popover");
        let controls = popup
            .contentViewController()
            .expect("model controller")
            .view();
        controls.setAppearance(Some(&appearance));
        let picker = find::<NSPopUpButton>(&controls, "chat.model.choice").expect("model picker");
        let slider = find::<NSSlider>(&controls, "chat.effort").expect("reasoning effort slider");
        assert_eq!(slider.numberOfTickMarks(), 3);
        assert_eq!(picker.indexOfSelectedItem(), 0);
        photo(&controls, theme, "model-effort");
        assert!(
            controls
                .window()
                .expect("popover window")
                .makeFirstResponder(Some(&slider))
        );
        let right = NSString::from_str("\u{f703}");
        let arrow=objc2_app_kit::NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            objc2_app_kit::NSEventType::KeyDown, NSPoint::ZERO, objc2_app_kit::NSEventModifierFlags::NumericPad|objc2_app_kit::NSEventModifierFlags::Function,
            0.,controls.window().expect("popover window").windowNumber(),None,&right,&right,false,124
        ).expect("in-process right arrow key");
        let count = calls.borrow().len();
        let popover_window = controls.window().expect("model popover window");
        popover_window.makeKeyWindow();
        popover_window.sendEvent(&arrow);
        assert_eq!(calls.borrow().len(), count + 1, "one command per key press");
        assert!(
            sent(calls, "effort", "high"),
            "Right Arrow selects the next negotiated effort level"
        );
        state
            .state
            .apply(&ChatEvent::ControlFailed {
                reason: "The provider rejected the requested reasoning effort.".into(),
            })
            .expect("provider can reject the setting");
        panel.update(&state);
        assert_eq!(
            slider.doubleValue(),
            1.,
            "pending or rejected selection cannot override negotiated effort"
        );
        assert_eq!(editor.string().to_string(), draft);
        picker.selectItemAtIndex(1);
        fire(&picker);
        assert!(sent(calls, "model", "mini"));
        panel.update(&state);
        panel.model_popover().close();
        settle(|| !panel.model_popover().isShown());
        assert_eq!(
            window.firstResponder().as_deref(),
            Some(&*editor as &objc2_app_kit::NSResponder)
        );
        let menu = mode.menu().expect("keyboard-accessible mode choices");
        assert!(window.makeFirstResponder(Some(&mode)));
        assert_eq!(
            window.firstResponder().as_deref(),
            Some(&*mode as &objc2_app_kit::NSResponder)
        );
        menu.performActionForItemAtIndex(menu.indexOfItemWithTitle(&NSString::from_str("Agent")));
        assert!(sent(calls, "mode", "agent"));
        panel.update(&state);
        show(panel.usage_popover(), &quota);
        assert!(calls.borrow().iter().rev().any(|i| matches!(i,Intent::RefreshUsage{host:h,provider_id,force:true} if h==&host && provider_id=="codex")));
        let quota_view = panel
            .usage_popover()
            .contentViewController()
            .expect("usage controller")
            .view();
        quota_view.setAppearance(Some(&appearance));
        let labels = fields(&quota_view).join(" ");
        for term in ["5-hour limit", "Weekly limit", "24%", "61%", "Resets"] {
            assert!(labels.contains(term), "{term} missing from {labels}");
        }
        photo(&quota_view, theme, "usage");
        let refresh =
            find::<NSButton>(&quota_view, "chat.usage.refresh").expect("usage refresh action");
        fire(&refresh);
        assert!(
            matches!(calls.borrow().last(),Some(Intent::RefreshUsage{host:h,provider_id,force:true}) if h==&host && provider_id=="codex")
        );
        let mut stale = usage();
        stale.status = UsageStatus::Stale;
        stale.message = Some("The provider is offline.".into());
        state.usage = Some(stale);
        panel.update(&state);
        assert!(
            fields(&quota_view)
                .join(" ")
                .to_lowercase()
                .contains("stale")
        );
        panel.usage_popover().close();
        settle(|| !panel.usage_popover().isShown());
        state.usage = Some(usage());
        state
            .state
            .apply(&ChatEvent::TurnStarted {
                turn_id: agent_chat_protocol::TurnId("fixture-turn".into()),
            })
            .expect("start turn");
        state
            .state
            .apply(&ChatEvent::ProviderTurn {
                id: "provider-turn".into(),
            })
            .expect("steer identity");
        panel.update(&state);
        parent.layoutSubtreeIfNeeded();
        assert!(
            !find::<NSButton>(parent, "chat.stop")
                .expect("stop")
                .isHiddenOrHasHiddenAncestor()
        );
        assert!(
            !find::<NSButton>(parent, "chat.steer")
                .expect("steer")
                .isHiddenOrHasHiddenAncestor()
        );
        photo(&area, theme, "active");
        let editor_scroll = editor.enclosingScrollView().expect("composer scroller");
        let before_wrap = editor_scroll.frame().size.height;
        let stop = find::<NSButton>(parent, "chat.stop").expect("stop action");
        fire(&stop);
        assert!(
            matches!(calls.borrow().last(), Some(Intent::Command(target, command))
                if target == &chat && matches!(&command.action, Action::StopTurn { turn_id }
                    if turn_id.0 == "fixture-turn"))
        );
        assert_eq!(
            editor.string().to_string(),
            draft,
            "stopping a turn keeps the unsent draft"
        );
        window.setContentSize(NSSize::new(440., 560.));
        panel.adjust_measure(440.);
        parent.layoutSubtreeIfNeeded();
        settle(|| {
            window.layoutIfNeeded();
            // SAFETY: these are the fixture editor's own TextKit 1 objects on the AppKit main thread.
            let (layout, container) = unsafe { editor.layoutManager().zip(editor.textContainer()) }
                .expect("fixture text system");
            let content_height = layout.usedRectForTextContainer(&container).size.height
                + 2. * editor.textContainerInset().height;
            editor_scroll.frame().size.height > before_wrap
                && editor_scroll.documentVisibleRect().size.height + 1. >= content_height
        });
        photo(&area, theme, "narrow");
        show(panel.model_popover(), &model);
        state.selected.as_mut().expect("selected chat").id = ChatId(format!("other-{theme}"));
        panel.update(&state);
        settle(|| !panel.model_popover().isShown());
        assert!(
            !panel.model_popover().isShown(),
            "model editor must close on chat switch"
        );
        let mut unsupported = usage();
        unsupported.status = UsageStatus::Unsupported;
        unsupported.windows.clear();
        state.usage = Some(unsupported);
        panel.update(&state);
        assert!(quota.isHiddenOrHasHiddenAncestor());
    }
    window.setContentSize(saved_size);
    panel.adjust_measure(saved_size.width);
    window.orderOut(None);
}
