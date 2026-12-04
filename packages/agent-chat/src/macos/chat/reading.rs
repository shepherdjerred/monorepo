//! Geometry shared by the inline response controls and viewport navigation.
use super::{button, fill_width, identify, row};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::{Retained, Weak},
    sel,
};
use objc2_app_kit::{
    NSControlSize, NSScrollView, NSStackView, NSTextView, NSView,
    NSViewBoundsDidChangeNotification, NSViewFrameDidChangeNotification,
};
use objc2_foundation::NSObjectNSDelayedPerforming;
use objc2_foundation::{
    NSArray, NSEdgeInsets, NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol,
    NSPoint, NSRange, NSRect, NSRunLoopCommonModes, NSSize,
};
use std::{cell::Cell, rc::Rc};

/// Return a line in the document view's flipped coordinates. Never ask TextKit
/// to lay out a stale range while storage is being edited.
pub(super) fn line(view: &NSTextView, index: usize) -> Option<NSRect> {
    // SAFETY: the view owns its unmodified TextKit stack, range is checked
    // against that same storage, and no output range is requested.
    unsafe {
        if index >= view.textStorage()?.length() {
            return None;
        }
        let layout = view.layoutManager()?;
        layout.ensureLayoutForCharacterRange(NSRange::new(index, 1));
        let glyph = layout.glyphIndexForCharacterAtIndex(index);
        let mut rect =
            layout.lineFragmentRectForGlyphAtIndex_effectiveRange(glyph, std::ptr::null_mut());
        let origin = view.textContainerOrigin();
        rect.origin.x += origin.x;
        rect.origin.y += origin.y;
        Some(rect)
    }
}

pub(super) fn scroll_y(scroll: &NSScrollView, y: f64) {
    let clip = scroll.contentView();
    let mut bounds = clip.bounds();
    bounds.origin.y = y;
    let constrained = clip.constrainBoundsRect(bounds);
    clip.scrollToPoint(constrained.origin);
    scroll.reflectScrolledClipView(&clip);
}

pub(super) fn at_end(view: &NSTextView, scroll: &NSScrollView) -> bool {
    let visible = scroll.documentVisibleRect();
    visible.origin.y + visible.size.height >= view.bounds().size.height - 4.
}

/// Resolve lazy line-fragment estimates before preserving a position across a
/// window resize or process relaunch. Streaming transcript edits stay incremental.
pub(super) fn finish_layout(view: &NSTextView) {
    // SAFETY: the main-thread view owns its original TextKit stack and neither
    // its layout manager nor its text container is replaced by this application.
    if let (Some(layout), Some(container)) = unsafe { (view.layoutManager(), view.textContainer()) }
    {
        layout.ensureLayoutForTextContainer(&container);
    }
}

struct Observation {
    pending: Cell<bool>,
    refresh: Rc<dyn Fn()>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AgentChatReadingScrollObserver"]
    #[ivars=Observation]
    struct Observer;
    // SAFETY: all required methods are inherited from NSObject.
    unsafe impl NSObjectProtocol for Observer {}
    impl Observer {
        #[unsafe(method(geometryChanged:))]
        fn geometry_changed(&self, _: &NSNotification) {
            // View frame notifications also fire during AppKit's constraint pass.
            // Change stack visibility only after TextKit and the clip view settle.
            if !self.ivars().pending.replace(true) {
                // SAFETY: this selector below accepts nil and runs on the same main thread.
                unsafe {
                    self.performSelector_withObject_afterDelay_inModes(sel!(refreshReading:), None, 0., &NSArray::from_slice(&[NSRunLoopCommonModes]));
                }
            }
        }
        #[unsafe(method(refreshReading:))]
        fn refresh_reading(&self, _: Option<&NSObject>) {
            self.ivars().pending.set(false);
            (self.ivars().refresh)();
        }
    }
);

pub(super) struct Reading {
    // Character range for the whole question, including its response controls.
    request: Rc<Cell<Option<NSRange>>>,
    refresh: Rc<dyn Fn()>,
    observer: Retained<Observer>,
}

impl Reading {
    pub(super) fn new(
        mtm: MainThreadMarker,
        parent: &NSStackView,
        text: &Retained<NSTextView>,
        scroll: &Retained<NSScrollView>,
        actions: &Retained<NSStackView>,
    ) -> Self {
        let request = Rc::new(Cell::new(None::<NSRange>));
        let jump = button(mtm, "Jump to Latest", {
            let scroll = Weak::from_retained(scroll);
            let text = Weak::from_retained(text);
            move || {
                if let (Some(scroll), Some(text)) = (scroll.load(), text.load()) {
                    scroll_y(&scroll, text.bounds().size.height);
                }
            }
        });
        identify(&jump, "chat.jumpToLatest", "Jump to latest message");
        let review = button(mtm, "Review Request", {
            let request = request.clone();
            let scroll = Weak::from_retained(scroll);
            let text = Weak::from_retained(text);
            move || {
                if let (Some(range), Some(scroll), Some(text)) =
                    (request.get(), scroll.load(), text.load())
                    && let Some(first) = line(&text, range.location)
                {
                    let end = line(&text, range.end() - 1)
                        .map_or(first.origin.y, |r| r.origin.y + r.size.height);
                    // A long provider prompt can exceed the entire viewport.
                    // Include its choices in the jump destination in that case.
                    let y = (first.origin.y - 12.)
                        .max(end + 12. - scroll.documentVisibleRect().size.height);
                    scroll_y(&scroll, y);
                }
            }
        });
        identify(&review, "chat.reviewRequest", "Review pending request");
        let navigation = row(mtm, 6.);
        navigation.setEdgeInsets(NSEdgeInsets {
            top: 3.,
            left: 0.,
            bottom: 3.,
            right: 3.,
        });
        navigation.addArrangedSubview(&NSView::new(mtm));
        for button in [&review, &jump] {
            button.setControlSize(NSControlSize::Small);
            button.setHidden(true);
            navigation.addArrangedSubview(button);
        }
        // Stack visibility collapses the entire row at rest, leaving the
        // transcript and its last line wholly unobscured when navigation appears.
        fill_width(parent, &navigation, 0.);
        navigation.setHidden(true);
        text.addSubview(actions);
        let refresh: Rc<dyn Fn()> = {
            let text = Weak::from_retained(text);
            let scroll = Weak::from_retained(scroll);
            let request = request.clone();
            let actions = Weak::from_retained(actions);
            let refreshing = Cell::new(false);
            Rc::new(move || {
                let (Some(text), Some(scroll), Some(actions)) =
                    (text.load(), scroll.load(), actions.load())
                else {
                    return;
                };
                if refreshing.replace(true) {
                    return;
                }
                let visible = scroll.documentVisibleRect();
                let end = request
                    .get()
                    .and_then(|r| line(&text, r.end().saturating_sub(1)));
                if let Some(end) = end {
                    // Line-fragment padding is in addition to the text container inset.
                    let x = text.textContainerOrigin().x + 5.;
                    let height = actions.fittingSize().height;
                    actions.setFrame(NSRect::new(
                        NSPoint::new(x, end.origin.y + 3.),
                        NSSize::new((text.bounds().size.width - 2. * x).max(1.), height),
                    ));
                    let top = end.origin.y + 3.;
                    let enough_visible = (top + height).min(visible.origin.y + visible.size.height)
                        - top.max(visible.origin.y)
                        >= height.min(visible.size.height) - 1.;
                    review.setHidden(enough_visible);
                } else {
                    review.setHidden(true);
                }
                jump.setHidden(at_end(&text, &scroll));
                navigation.setHidden(jump.isHidden() && review.isHidden());
                refreshing.set(false);
            })
        };
        let object = Observer::alloc(mtm).set_ivars(Observation {
            pending: Cell::new(false),
            refresh: refresh.clone(),
        });
        let clip = scroll.contentView();
        clip.setPostsBoundsChangedNotifications(true);
        clip.setPostsFrameChangedNotifications(true);
        text.setPostsFrameChangedNotifications(true);
        // SAFETY: both AppKit views live on the main thread, and the observer
        // implements the single-notification selector for its entire lifetime.
        let observer = unsafe {
            let observer: Retained<Observer> = msg_send![super(object), init];
            let center = NSNotificationCenter::defaultCenter();
            center.addObserver_selector_name_object(
                &observer,
                sel!(geometryChanged:),
                Some(NSViewBoundsDidChangeNotification),
                Some(&clip),
            );
            center.addObserver_selector_name_object(
                &observer,
                sel!(geometryChanged:),
                Some(NSViewFrameDidChangeNotification),
                Some(&clip),
            );
            center.addObserver_selector_name_object(
                &observer,
                sel!(geometryChanged:),
                Some(NSViewFrameDidChangeNotification),
                Some(text),
            );
            observer
        };
        Self {
            request,
            refresh,
            observer,
        }
    }
    pub(super) fn update(&self, request: Option<NSRange>) {
        self.request.set(request);
        (self.refresh)();
    }
}
impl Drop for Reading {
    fn drop(&mut self) {
        // SAFETY: the registration belongs to this observer and Drop is main-thread-only.
        unsafe {
            NSNotificationCenter::defaultCenter().removeObserver(&self.observer);
        }
    }
}
