//! The main-thread NSTextView delegate preserves AppKit's text input and editing commands.
use objc2::{
    DefinedClass, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{ProtocolObject, Sel},
    sel,
};
use objc2_app_kit::{
    NSEventModifierFlags, NSFont, NSLayoutConstraint, NSScrollView, NSTextDelegate,
    NSTextInputClient, NSTextView, NSTextViewDelegate,
};
use objc2_foundation::{
    MainThreadMarker, NSArray, NSNotification, NSObject, NSObjectNSDelayedPerforming,
    NSObjectProtocol, NSRect, NSRunLoopCommonModes, NSSize,
};
use std::{
    cell::{Cell, OnceCell},
    rc::Rc,
};

#[derive(Default)]
struct Metrics {
    height: OnceCell<Retained<NSLayoutConstraint>>,
    measuring: Cell<bool>,
    pending: Cell<bool>,
}

define_class!(
    // SAFETY: main-thread NSScrollView forwards frame changes before measuring its
    // own document and never mutates the NSTextView or its selection.
    #[unsafe(super(NSScrollView))]
    #[thread_kind=MainThreadOnly]
    #[ivars=Metrics]
    #[name="AgentChatGrowingEditorScroll"]
    struct GrowingScroll;

    impl GrowingScroll {
        #[unsafe(method(reflowEditor:))]
        fn reflow(&self,_:Option<&objc2::runtime::AnyObject>) {
            self.ivars().pending.set(false);
            self.measure();
        }
        #[unsafe(method(setFrame:))]
        fn frame_rect_changed(&self,rect:NSRect) {
            let previous=self.frame().size.width;
            // SAFETY: forward NSView's native setFrame: selector unchanged.
            unsafe {let _:()=msg_send![super(self),setFrame:rect];}
            if (previous-rect.size.width).abs()>0.5 {self.schedule();}
        }
        #[unsafe(method(setFrameSize:))]
        fn frame_changed(&self,size:NSSize) {
            let previous=self.frame().size.width;
            // SAFETY: forward NSView's native setFrameSize: selector unchanged.
            unsafe {let _:()=msg_send![super(self),setFrameSize:size];}
            if (previous-size.width).abs()>0.5 {self.schedule();}
        }
    }
);

impl GrowingScroll {
    fn schedule(&self) {
        if self.ivars().height.get().is_none() || self.ivars().pending.replace(true) {
            return;
        }
        // AppKit is applying the width constraint in setFrame:. Update the height
        // after that pass so a narrower split never changes the constraint graph
        // from within its own layout. Common modes cover live window resizing.
        // SAFETY: the typed reflowEditor: selector above accepts nil; this view
        // and Foundation's constant run-loop mode are used on the main thread.
        unsafe {
            let modes = NSArray::from_slice(&[NSRunLoopCommonModes]);
            self.performSelector_withObject_afterDelay_inModes(
                sel!(reflowEditor:),
                None,
                0.,
                &modes,
            );
        }
    }
    fn measure(&self) {
        let Some(height) = self.ivars().height.get() else {
            return;
        };
        if self.ivars().measuring.replace(true) {
            return;
        }
        if let Some(document) = self.documentView()
            && let Some(text) = document.downcast_ref::<NSTextView>()
        {
            // SAFETY: this NSTextView owns its original TextKit 1 container and
            // layout manager for its entire lifetime. We read them on the main thread.
            let system = unsafe { text.layoutManager().zip(text.textContainer()) };
            if let Some((layout, container)) = system {
                let font = text
                    .font()
                    .unwrap_or_else(|| NSFont::systemFontOfSize(NSFont::systemFontSize()));
                let line = layout.defaultLineHeightForFont(&font);
                // Limit layout work on long pasted drafts to the visible six lines.
                let viewport = NSRect::new(
                    Default::default(),
                    NSSize::new(container.containerSize().width, 6. * line + 1.),
                );
                layout.ensureLayoutForBoundingRect_inTextContainer(viewport, &container);
                let bottom = |r: NSRect| r.origin.y + r.size.height;
                let used = bottom(layout.usedRectForTextContainer(&container));
                let extra = bottom(layout.extraLineFragmentRect());
                let desired = (used.max(extra).clamp(line, 6. * line)
                    + 2. * text.textContainerInset().height)
                    .ceil();
                if (height.constant() - desired).abs() > 0.5 {
                    height.setConstant(desired);
                }
            }
        }
        self.ivars().measuring.set(false);
    }
}

pub(super) fn scroll(mtm: MainThreadMarker, frame: NSRect) -> Retained<NSScrollView> {
    let this = GrowingScroll::alloc(mtm).set_ivars(Metrics::default());
    // SAFETY: call NSScrollView's designated initializer after supplying Rust ivars.
    let this: Retained<GrowingScroll> = unsafe { msg_send![super(this),initWithFrame:frame] };
    let height = this.heightAnchor().constraintEqualToConstant(30.);
    height.setActive(true);
    let _ = this.ivars().height.set(height);
    this.into_super()
}

pub(super) fn resize(text: &NSTextView) {
    if let Some(scroll) = text.enclosingScrollView()
        && let Some(growing) = scroll.downcast_ref::<GrowingScroll>()
    {
        growing.measure();
    }
}

pub(super) struct Callbacks {
    changed: Rc<dyn Fn()>,
    submit: Rc<dyn Fn()>,
    complete: Rc<dyn Fn() -> bool>,
}

define_class!(
    // SAFETY: This main-thread-only NSObject implements only the declared
    // AppKit delegate selectors with the signatures from their protocols.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Callbacks]
    #[name = "AgentChatComposerDelegate"]
    pub(super) struct ComposerDelegate;

    // SAFETY: NSObject supplies this protocol's required methods.
    unsafe impl NSObjectProtocol for ComposerDelegate {}

    // SAFETY: AppKit calls textDidChange: on the main thread with an NSNotification.
    unsafe impl NSTextDelegate for ComposerDelegate {
        #[unsafe(method(textDidChange:))]
        fn changed(&self, _: &NSNotification) {
            (self.ivars().changed)();
        }
    }

    // SAFETY: The selector and return type match NSTextViewDelegate. Other
    // input commands are returned to AppKit for native composition and editing.
    unsafe impl NSTextViewDelegate for ComposerDelegate {
        #[unsafe(method(textView:doCommandBySelector:))]
        fn command(&self, text: &NSTextView, command: Sel) -> bool {
            let flags = text
                .window()
                .and_then(|window| window.currentEvent())
                .map(|event| event.modifierFlags())
                .unwrap_or_else(NSEventModifierFlags::empty);
            let modified = flags.intersects(
                NSEventModifierFlags::Shift
                    | NSEventModifierFlags::Option
                    | NSEventModifierFlags::Control
                    | NSEventModifierFlags::Command,
            );
            if text.hasMarkedText() {
                false
            } else if command == sel!(insertTab:) && (self.ivars().complete)() {
                true
            } else if command == sel!(insertNewline:) && !modified {
                (self.ivars().submit)();
                true
            } else if let Some(window) = text.window()
                && (command == sel!(insertTab:) || command == sel!(insertBacktab:))
            {
                if command == sel!(insertBacktab:) {
                    window.selectPreviousKeyView(Some(text));
                } else {
                    window.selectNextKeyView(Some(text));
                }
                true
            } else {
                false
            }
        }
    }
);

impl ComposerDelegate {
    pub(super) fn install(
        mtm: MainThreadMarker,
        text: &NSTextView,
        changed: Rc<dyn Fn()>,
        submit: Rc<dyn Fn()>,
        complete: Rc<dyn Fn() -> bool>,
    ) -> Retained<Self> {
        let delegate = Self::alloc(mtm).set_ivars(Callbacks {
            changed,
            submit,
            complete,
        });
        // SAFETY: Our NSObject subclass has initialized Rust ivars. NSObject's
        // designated init takes no additional arguments and returns this object.
        let delegate: Retained<Self> = unsafe { msg_send![super(delegate), init] };
        text.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        delegate
    }
}
