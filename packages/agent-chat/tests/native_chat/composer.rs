use super::*;
use agent_chat_protocol::{AttachmentRef, PromptPart};
use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSRunLoop};

#[expect(
    unsafe_code,
    reason = "typed NSButtons send stock target-action clicks on the test main thread"
)]
pub(super) fn wrapping_and_chips(
    window: &NSWindow,
    parent: &NSView,
    panel: &mut ChatPanel,
    state: &ClientState,
    editor: &NSTextView,
    calls: &Rc<RefCell<Vec<Intent>>>,
) {
    let original = parent.frame().size;
    // The bitmap-capture backdrop is an NSBox whose content view can otherwise
    // expand independently of the offscreen window. Assign the same definite
    // viewport width that NSSplitView supplies in the running application.
    let viewport = parent
        .widthAnchor()
        .constraintEqualToConstant(original.width);
    viewport.setActive(true);
    let resize = |width: f64| {
        window.setContentSize(NSSize::new(width, original.height));
        viewport.setConstant(width);
        panel.adjust_measure(width);
        window.layoutIfNeeded();
        // Deliver the resize callback AppKit schedules after its width pass.
        // SAFETY: the built-in Foundation run-loop mode is a valid constant.
        let mode = unsafe { NSDefaultRunLoopMode };
        NSRunLoop::currentRunLoop()
            .runMode_beforeDate(mode, &NSDate::dateWithTimeIntervalSinceNow(0.01));
        window.layoutIfNeeded();
    };
    let scroll = editor
        .enclosingScrollView()
        .expect("native editor scroller");
    resize(680.);
    let paragraph = "Review the changes in the project before the next release. ".repeat(4);
    editor.setString(&NSString::from_str(&paragraph));
    editor.didChangeText();
    parent.layoutSubtreeIfNeeded();
    let wide_height = scroll.frame().size.height;
    let wide_width = scroll.frame().size.width;
    editor.setSelectedRange(NSRange::new(2, 7));
    resize(420.);
    let wait_for_layout = |condition: &dyn Fn(f64) -> bool| {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
        // SAFETY: Foundation provides the shared default run-loop mode.
        let mode = unsafe { NSDefaultRunLoopMode };
        let run_loop = NSRunLoop::currentRunLoop();
        while !condition(scroll.frame().size.height) && std::time::Instant::now() < until {
            run_loop.runMode_beforeDate(mode, &NSDate::dateWithTimeIntervalSinceNow(0.01));
            window.layoutIfNeeded();
        }
    };
    wait_for_layout(&|h| h > wide_height);
    let narrow_height = scroll.frame().size.height;
    assert!(
        narrow_height > wide_height,
        "soft-wrapped paragraph grows on resize: {wide_width}×{wide_height} → {}×{narrow_height}; editor={} parent={} window={} panel={}",
        scroll.frame().size.width,
        editor.frame().size.width,
        parent.frame().size.width,
        window.frame().size.width,
        panel.view.frame().size.width
    );
    assert_eq!(editor.selectedRange(), NSRange::new(2, 7));
    resize(680.);
    wait_for_layout(&|h| (h - wide_height).abs() <= 1.);
    assert!(
        (scroll.frame().size.height - wide_height).abs() <= 1.,
        "editor shrinks when widened without a keystroke"
    );
    let chat = &state.selected.as_ref().expect("fixture chat").id;
    let file = AttachmentRef {
        id: "removable".into(),
        name: "Pairing notes.pdf".into(),
        mime: "application/pdf".into(),
        size: 100,
    };
    panel.uploaded(chat, &file);
    panel.update(state);
    parent.layoutSubtreeIfNeeded();
    let remove =
        find::<NSButton>(parent, "chat.composer.remove.0").expect("visible remove control");
    assert!(!remove.isHiddenOrHasHiddenAncestor());
    let preview = find::<NSButton>(parent, "chat.composer.preview.0").expect("attachment preview");
    assert!(preview.title().to_string().contains("Pairing notes.pdf"));
    // SAFETY: each retained native control has a single-sender target action.
    unsafe {
        preview.performClick(None);
    }
    assert!(matches!(calls.borrow().last(),Some(Intent::Preview(_,f)) if f==&file));
    // SAFETY: invoke the same single-sender action on the retained remove button.
    unsafe {
        remove.performClick(None);
    }
    assert!(
        matches!(calls.borrow().last(),Some(Intent::SaveDraft(_,d)) if d.text==paragraph && !d.parts.contains(&PromptPart::Attachment{file:file.clone()}))
    );
    assert!(
        find::<NSButton>(parent, "chat.composer.remove.0")
            .is_none_or(|button| button.isHiddenOrHasHiddenAncestor())
    );
    assert_eq!(editor.selectedRange(), NSRange::new(2, 7));
    window.setContentSize(original);
    viewport.setActive(false);
    panel.adjust_measure(original.width);
    parent.layoutSubtreeIfNeeded();
}
