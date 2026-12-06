//! AppKit retains a popover's content controller but holds its delegate weakly.
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::{Retained, Weak},
};
use objc2_app_kit::{NSPopoverDelegate, NSTextView};
use objc2_foundation::{NSNotification, NSObject, NSObjectProtocol};
use std::cell::RefCell;
define_class!(
    // SAFETY: this main-thread NSObject only stores a weak reference to our editor.
    #[unsafe(super(NSObject))]
    #[thread_kind=MainThreadOnly]
    #[ivars=RefCell<Option<Weak<NSTextView>>>]
    #[name="AgentChatComposerPopoverDelegate"]
    pub(super) struct Focus;
    // SAFETY: NSObject implements this protocol.
    unsafe impl NSObjectProtocol for Focus {}
    // SAFETY: AppKit invokes the typed delegate selector on the main thread.
    unsafe impl NSPopoverDelegate for Focus {
        #[unsafe(method(popoverDidClose:))]
        fn closed(&self,_note:&NSNotification){
            if let Some(editor)=self.ivars().borrow().as_ref().and_then(Weak::load)
                && let Some(window)=editor.window() && !editor.isHiddenOrHasHiddenAncestor(){
                window.makeFirstResponder(Some(&editor));
            }
        }
    }
);
impl Focus {
    pub(super) fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(RefCell::default());
        // SAFETY: initialize the inherited NSObject after installing the Rust ivar.
        unsafe { msg_send![super(this), init] }
    }
    pub(super) fn assign(&self, editor: &Retained<NSTextView>) {
        self.ivars().replace(Some(Weak::from_retained(editor)));
    }
}
