//! Shared construction of standard AppKit controls.
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, ffi, msg_send, rc::Retained,
    runtime::AnyObject, sel,
};
use objc2_app_kit::{
    NSButton, NSControl, NSLayoutAttribute, NSMenu, NSMenuItem, NSStackView, NSTextField,
    NSUserInterfaceLayoutOrientation, NSView,
};
use objc2_foundation::{NSEdgeInsets, NSObject, NSObjectProtocol, NSString};

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AgentChatControlAction"]
    #[ivars = Box<dyn Fn()>]
    struct ControlAction;
    // SAFETY: the class inherits NSObject's protocol implementation.
    unsafe impl NSObjectProtocol for ControlAction {}
    impl ControlAction {
        #[unsafe(method(invoke:))]
        fn invoke(&self, _sender: &AnyObject) { (self.ivars())() }
    }
);

/// NSControl keeps its action target weakly. Attach its owner to that control
/// so replacing content or closing a sheet releases its callback as well.
fn attached_action(
    mtm: MainThreadMarker,
    owner: &AnyObject,
    action: impl Fn() + 'static,
) -> Retained<ControlAction> {
    static ACTION_KEY: u8 = 0;
    let target = ControlAction::alloc(mtm).set_ivars(Box::new(action));
    // SAFETY: NSObject's initializer is valid here, and this main-thread-only target
    // implements invoke: with the argument expected by AppKit's target-action API.
    unsafe {
        let target: Retained<ControlAction> = msg_send![super(target), init];
        ffi::objc_setAssociatedObject(
            (owner as *const AnyObject).cast_mut().cast(),
            (&raw const ACTION_KEY).cast(),
            Retained::as_ptr(&target).cast_mut().cast(),
            ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        target
    }
}
pub(super) fn bind(mtm: MainThreadMarker, control: &NSControl, action: impl Fn() + 'static) {
    let target = attached_action(mtm, control, action);
    // SAFETY: invoke: receives the sender, and the control owns its action target.
    unsafe {
        control.setTarget(Some(&target));
        control.setAction(Some(sel!(invoke:)));
    }
}
pub(super) fn menu_action(
    mtm: MainThreadMarker,
    menu: &NSMenu,
    title: &str,
    action: impl Fn() + 'static,
) -> Retained<NSMenuItem> {
    let item = NSMenuItem::new(mtm);
    item.setTitle(&NSString::from_str(title));
    let target = attached_action(mtm, &item, action);
    // SAFETY: the menu item keeps its own single-sender target alive.
    unsafe {
        item.setTarget(Some(&target));
        item.setAction(Some(sel!(invoke:)));
    }
    menu.addItem(&item);
    item
}

pub(super) fn button(
    mtm: MainThreadMarker,
    title: &str,
    action: impl Fn() + 'static,
) -> Retained<NSButton> {
    // SAFETY: the convenience constructor permits a nil target and action.
    let button = unsafe {
        NSButton::buttonWithTitle_target_action(&NSString::from_str(title), None, None, mtm)
    };
    bind(mtm, &button, action);
    button
}

pub(super) fn label(mtm: MainThreadMarker, text: &str) -> Retained<NSTextField> {
    NSTextField::labelWithString(&NSString::from_str(text), mtm)
}

pub(super) fn column(mtm: MainThreadMarker, spacing: f64) -> Retained<NSStackView> {
    let stack = NSStackView::new(mtm);
    stack.setOrientation(NSUserInterfaceLayoutOrientation::Vertical);
    stack.setAlignment(NSLayoutAttribute::Leading);
    stack.setSpacing(spacing);
    stack
}

pub(super) fn row(mtm: MainThreadMarker, spacing: f64) -> Retained<NSStackView> {
    let stack = NSStackView::new(mtm);
    stack.setOrientation(NSUserInterfaceLayoutOrientation::Horizontal);
    stack.setAlignment(NSLayoutAttribute::CenterY);
    stack.setSpacing(spacing);
    stack
}

pub(super) fn inset(stack: &NSStackView, points: f64) {
    stack.setEdgeInsets(NSEdgeInsets {
        top: points,
        left: points,
        bottom: points,
        right: points,
    });
}

/// Adds a child and pins all four edges to the parent.
pub(super) fn pin(child: &NSView, parent: &NSView) {
    parent.addSubview(child);
    child.setTranslatesAutoresizingMaskIntoConstraints(false);
    child
        .leadingAnchor()
        .constraintEqualToAnchor(&parent.leadingAnchor())
        .setActive(true);
    child
        .trailingAnchor()
        .constraintEqualToAnchor(&parent.trailingAnchor())
        .setActive(true);
    child
        .topAnchor()
        .constraintEqualToAnchor(&parent.topAnchor())
        .setActive(true);
    child
        .bottomAnchor()
        .constraintEqualToAnchor(&parent.bottomAnchor())
        .setActive(true);
}
