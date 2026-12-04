//! Native link actions for inline thought and tool disclosures in TextKit.
use objc2::{
    DefinedClass, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, ProtocolObject},
};
use objc2_app_kit::{
    NSLinkAttributeName, NSMutableParagraphStyle, NSParagraphStyleAttributeName, NSTextDelegate,
    NSTextView, NSTextViewDelegate,
};
use objc2_foundation::{NSDictionary, NSObject, NSObjectProtocol, NSRange, NSString, NSURL};

const PREFIX: &str = "agentchat-activity:";

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind=MainThreadOnly]
    #[name="AgentChatTranscriptDelegate"]
    #[ivars=Box<dyn Fn(u64)>]
    pub(super) struct Delegate;
    // SAFETY: NSObject implements its required selectors.
    unsafe impl NSObjectProtocol for Delegate {}
    // SAFETY: notification callbacks from this protocol are optional.
    unsafe impl NSTextDelegate for Delegate {}
    // SAFETY: AppKit passes an Objective-C link value and a UTF-16 index.
    unsafe impl NSTextViewDelegate for Delegate {
        #[unsafe(method(textView:clickedOnLink:atIndex:))]
        fn clicked(&self,_:&NSTextView,link:&AnyObject,_:usize)->bool {
            if let Some(seq)=link.downcast_ref::<NSURL>().and_then(NSURL::absoluteString)
                .and_then(|url|url.to_string().strip_prefix(PREFIX)?.parse().ok()) {
                (self.ivars())(seq);
                true
            } else {false}
        }
    }
);

impl Delegate {
    pub(super) fn install(text: &NSTextView, clicked: impl Fn(u64) + 'static) -> Retained<Self> {
        let object = Self::alloc(text.mtm()).set_ivars(Box::new(clicked));
        // SAFETY: NSObject's init is its designated initializer. The panel
        // holds this instance for the lifetime of the text view's weak delegate.
        let delegate: Retained<Self> = unsafe { msg_send![super(object), init] };
        text.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // SAFETY: the empty dictionary has no mismatched attribute values.
        // Genuine web links carry their own link color and underline. Local
        // disclosure titles retain the normal secondary label treatment.
        unsafe {
            text.setLinkTextAttributes(Some(&NSDictionary::new()));
        }
        delegate
    }
}

pub(super) fn clear(text: &NSTextView, range: NSRange) {
    // SAFETY: the view owns the storage and range is expressed in UTF-16.
    unsafe {
        if let Some(storage) = text.textStorage() {
            storage.setAttributes_range(None, range);
        }
    }
}

pub(super) fn paragraph(
    text: &NSTextView,
    range: NSRange,
    line_spacing: f64,
    after: f64,
    height: Option<f64>,
) {
    let style = NSMutableParagraphStyle::new();
    style.setLineSpacing(line_spacing);
    style.setParagraphSpacing(after);
    if let Some(height) = height {
        style.setMinimumLineHeight(height);
        style.setMaximumLineHeight(height);
    }
    // SAFETY: NSParagraphStyleAttributeName takes an NSParagraphStyle object.
    unsafe {
        if let Some(storage) = text.textStorage() {
            storage.addAttribute_value_range(NSParagraphStyleAttributeName, &style, range);
        }
    }
}

pub(super) fn link(text: &NSTextView, sequence: u64, range: NSRange) {
    if let Some(url) = NSURL::URLWithString(&NSString::from_str(&format!("{PREFIX}{sequence}"))) {
        // SAFETY: NSURL is the documented link attribute value. The range is
        // the UTF-16 extent of this row's current title in the same view.
        unsafe {
            if let Some(storage) = text.textStorage() {
                storage.addAttribute_value_range(NSLinkAttributeName, &url, range);
            }
        }
    }
}
