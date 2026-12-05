//! Native text editing and drag destination with support for host-bound attachments.
use objc2::runtime::ProtocolObject;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained};
use objc2_app_kit::{
    NSAccessibility, NSBitmapImageFileType, NSBitmapImageRep, NSColor, NSDragOperation,
    NSDraggingInfo, NSFont, NSPasteboard, NSTextFieldCell, NSTextInputClient, NSTextView,
};
use objc2_foundation::{NSArray, NSDictionary, NSRect, NSString, NSURL};
use std::{path::PathBuf, rc::Rc};

pub(super) enum Media {
    File(PathBuf),
    Bytes(String, Vec<u8>),
    Error(String),
}
pub(super) type Receive = Rc<dyn Fn(Media)>;
struct EditorData {
    receive: Receive,
    placeholder: Retained<NSTextFieldCell>,
}
const FORMATS: [&str; 4] = [
    "public.file-url",
    "public.png",
    "com.adobe.pdf",
    "public.tiff",
];
fn offered(board: &NSPasteboard) -> Option<Retained<NSString>> {
    let types = FORMATS
        .iter()
        .map(|s| NSString::from_str(s))
        .collect::<Vec<_>>();
    board.availableTypeFromArray(&NSArray::from_retained_slice(&types))
}

define_class!(
    // SAFETY: standard NSTextView with typed overrides for the native pasteboard protocol.
    #[unsafe(super(NSTextView))]
    #[thread_kind=MainThreadOnly]
    #[name="AgentChatComposerTextView"]
    #[ivars=EditorData]
    struct ComposerTextView;
    impl ComposerTextView {
        #[unsafe(method(drawRect:))]
        fn draw(&self, rect: NSRect) {
            // SAFETY: preserve NSTextView's native display and insertion area before drawing the empty-state hint.
            unsafe { let _: () = msg_send![super(self), drawRect: rect]; }
            if self.string().length() == 0 && !self.hasMarkedText() {
                let inset = self.textContainerInset();
                let mut frame = self.bounds();
                frame.origin.x += inset.width + 3.;
                frame.origin.y += inset.height;
                frame.size.width = (frame.size.width - 2. * inset.width - 6.).max(0.);
                frame.size.height = self.ivars().placeholder.cellSize().height;
                self.ivars().placeholder.drawWithFrame_inView(frame, self);
            }
        }
        #[unsafe(method(draggingEntered:))]
        fn entered(&self,drag:&ProtocolObject<dyn NSDraggingInfo>)->NSDragOperation {
            if offered(&drag.draggingPasteboard()).is_some(){NSDragOperation::Copy & drag.draggingSourceOperationMask()}else{
                // SAFETY: forward the live NSDraggingInfo unchanged for NSTextView's native text drags.
                unsafe{msg_send![super(self),draggingEntered:drag]}
            }
        }
        #[unsafe(method(draggingUpdated:))]
        fn moved(&self,drag:&ProtocolObject<dyn NSDraggingInfo>)->NSDragOperation {
            if offered(&drag.draggingPasteboard()).is_some(){NSDragOperation::Copy & drag.draggingSourceOperationMask()}else{
                // SAFETY: preserve NSTextView's insertion feedback for plain-text drags.
                unsafe{msg_send![super(self),draggingUpdated:drag]}
            }
        }
        #[unsafe(method(performDragOperation:))]
        fn dropped(&self,drag:&ProtocolObject<dyn NSDraggingInfo>)->bool {
            let board=drag.draggingPasteboard();
            if let Some(format)=offered(&board){(self.ivars().receive)(read(&board,&format.to_string()));true}else{
                // SAFETY: forward text drops to the superclass with the original session.
                unsafe{msg_send![super(self),performDragOperation:drag]}
            }
        }
        #[unsafe(method_id(readablePasteboardTypes))]
        fn readable(&self)->Retained<NSArray<NSString>> {
            // SAFETY: this is NSTextView's native -readablePasteboardTypes signature.
            let original:Retained<NSArray<NSString>>=unsafe{msg_send![super(self),readablePasteboardTypes]};
            let mut types:Vec<_>=FORMATS.iter().map(|v|NSString::from_str(v)).collect();
            types.extend(original.iter()); NSArray::from_retained_slice(&types)
        }
        #[unsafe(method(readSelectionFromPasteboard:type:))]
        fn read(&self, board:&NSPasteboard, format:&NSString)->bool {
            let name=format.to_string();
            if FORMATS.contains(&name.as_str()) {
                (self.ivars().receive)(read(board,&name));
                true
            } else {
                // SAFETY: the superclass receives the same live board/type AppKit supplied.
                unsafe{msg_send![super(self),readSelectionFromPasteboard:board, type:format]}
            }
        }
    }
);

fn read(board: &NSPasteboard, name: &str) -> Media {
    let kind = NSString::from_str(name);
    if name == "public.file-url" {
        if board.pasteboardItems().is_some_and(|items| items.len() > 1) {
            return Media::Error("Attach one file at a time.".into());
        }
        let path = board
            .stringForType(&kind)
            .and_then(|s| NSURL::URLWithString(&s))
            .filter(|url| url.isFileURL())
            .and_then(|url| url.path());
        return path.map_or_else(
            || Media::Error("The pasted file URL is unavailable.".into()),
            |s| Media::File(PathBuf::from(s.to_string())),
        );
    }
    let Some(data) = board.dataForType(&kind) else {
        return Media::Error("The clipboard attachment is unavailable.".into());
    };
    if data.len() > agent_chat_protocol::MAX_ATTACHMENT_BYTES {
        return Media::Error("Attachments can be up to 16 MiB.".into());
    }
    if name == "public.tiff" {
        let Some(image) = NSBitmapImageRep::imageRepWithData(&data) else {
            return Media::Error("The clipboard image could not be read.".into());
        };
        // SAFETY: the PNG exporter accepts an empty options dictionary.
        return unsafe {
            image.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }
        .map_or_else(
            || Media::Error("The clipboard image could not be converted to PNG.".into()),
            |p| {
                if p.len() <= agent_chat_protocol::MAX_ATTACHMENT_BYTES {
                    Media::Bytes("Clipboard.png".into(), p.to_vec())
                } else {
                    Media::Error("Attachments can be up to 16 MiB.".into())
                }
            },
        );
    }
    Media::Bytes(
        if name == "com.adobe.pdf" {
            "Clipboard.pdf"
        } else {
            "Clipboard.png"
        }
        .into(),
        data.to_vec(),
    )
}

pub(super) fn composer(
    mtm: MainThreadMarker,
    frame: NSRect,
    receive: Receive,
) -> Retained<NSTextView> {
    let hint = NSString::from_str("Message your agent…");
    let placeholder = NSTextFieldCell::initTextCell(NSTextFieldCell::alloc(mtm), &hint);
    placeholder.setTextColor(Some(&NSColor::placeholderTextColor()));
    placeholder.setFont(Some(&NSFont::systemFontOfSize(NSFont::systemFontSize())));
    let this = ComposerTextView::alloc(mtm).set_ivars(EditorData {
        receive,
        placeholder,
    });
    // SAFETY: NSTextView's designated frame initializer builds its owned text system.
    let this: Retained<ComposerTextView> = unsafe { msg_send![super(this),initWithFrame:frame] };
    this.setAccessibilityPlaceholderValue(Some(&hint));
    let mut types: Vec<_> = this.registeredDraggedTypes().iter().collect();
    types.extend(FORMATS.iter().map(|v| NSString::from_str(v)));
    this.registerForDraggedTypes(&NSArray::from_retained_slice(&types));
    this.into_super()
}
