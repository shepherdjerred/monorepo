//! Select negotiated reasoning levels one tick at a time with the arrow keys.
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained};
use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSSlider, NSUserInterfaceLayoutDirection};

define_class!(
    // SAFETY: this is an NSSlider with the documented keyDown: event signature.
    #[unsafe(super(NSSlider))]
    #[thread_kind = MainThreadOnly]
    #[name = "AgentChatReasoningSlider"]
    struct EffortSlider;

    impl EffortSlider {
        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            let modifiers = NSEventModifierFlags::Command | NSEventModifierFlags::Option
                | NSEventModifierFlags::Control | NSEventModifierFlags::Shift;
            let direction = match event.keyCode() {
                123 => -1.,
                124 => 1.,
                _ => 0.,
            };
            if self.isEnabled() && direction != 0. && !event.modifierFlags().intersects(modifiers) {
                let rtl = self.userInterfaceLayoutDirection() == NSUserInterfaceLayoutDirection::RightToLeft;
                let current = self.doubleValue();
                let next = (current.round() + if rtl { -direction } else { direction })
                    .clamp(self.minValue(), self.maxValue());
                if current != next {
                    self.setDoubleValue(next);
                    // SAFETY: dispatch the slider's own registered target and action on the main thread.
                    unsafe { self.sendAction_to(self.action(), self.target().as_deref()); }
                }
            } else {
                // SAFETY: all other editing, navigation, and modified key events belong to AppKit.
                unsafe { let _: () = msg_send![super(self), keyDown: event]; }
            }
        }
    }
);

pub(super) fn new(mtm: MainThreadMarker) -> Retained<NSSlider> {
    let slider = EffortSlider::alloc(mtm).set_ivars(());
    // SAFETY: NSSlider supplies its designated frame initializer on the main thread.
    let slider: Retained<EffortSlider> =
        unsafe { msg_send![super(slider), initWithFrame: objc2_foundation::NSRect::ZERO] };
    slider.into_super()
}
