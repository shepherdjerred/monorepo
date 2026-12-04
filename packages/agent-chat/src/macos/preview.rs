//! Display chat-scoped attachment bytes using the system image, PDF, and text views.
use agent_chat_protocol::AttachmentRef;
use objc2::{AnyThread, MainThreadOnly, rc::Retained};
use objc2_app_kit::{
    NSAlert, NSImage, NSImageScaling, NSImageView, NSScrollView, NSTextView, NSView, NSWindow,
};
use objc2_foundation::{NSData, NSPoint, NSRect, NSSize, NSString};
use objc2_pdf_kit::{PDFDocument, PDFView};

pub(super) fn show(owner: &NSWindow, file: &AttachmentRef, bytes: &[u8]) -> Result<(), String> {
    let mtm = owner.mtm();
    let size = owner
        .contentView()
        .map_or(NSSize::new(520., 360.), |view| view.bounds().size);
    let frame = NSRect::new(
        NSPoint::ZERO,
        NSSize::new(
            (size.width - 120.).clamp(220., 580.),
            (size.height - 170.).clamp(150., 420.),
        ),
    );
    let view: Retained<NSView> = match file.mime.as_str() {
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" => {
            let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(bytes))
                .ok_or("macOS could not read this image.")?;
            let view = NSImageView::imageViewWithImage(&image, mtm);
            view.setImageScaling(NSImageScaling::ScaleProportionallyDown);
            view.setFrame(frame);
            view.into_super().into_super()
        }
        "application/pdf" => {
            #[expect(
                unsafe_code,
                reason = "PDFKit's generated data and view initializers require the caller to manage main-thread use and object lifetimes"
            )]
            // SAFETY: the view is created on its owning window's main thread. PDFKit
            // retains its document and NSData owns the supplied bytes.
            let view = unsafe {
                let pdf =
                    PDFDocument::initWithData(PDFDocument::alloc(), &NSData::with_bytes(bytes))
                        .ok_or("PDFKit could not open this document.")?;
                let view = PDFView::initWithFrame(PDFView::alloc(mtm), frame);
                view.setDocument(Some(&pdf));
                view.setAutoScales(true);
                view
            };
            view.into_super()
        }
        "text/plain" => {
            let content = std::str::from_utf8(bytes).map_err(|e| e.to_string())?;
            let scroll = NSScrollView::initWithFrame(NSScrollView::alloc(mtm), frame);
            scroll.setHasVerticalScroller(true);
            let text = NSTextView::initWithFrame(NSTextView::alloc(mtm), scroll.bounds());
            text.setEditable(false);
            text.setSelectable(true);
            text.setVerticallyResizable(true);
            text.setString(&NSString::from_str(content));
            scroll.setDocumentView(Some(&text));
            scroll.into_super()
        }
        other => return Err(format!("Preview is unavailable for {other}.")),
    };
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str(&file.name));
    alert.setAccessoryView(Some(&view));
    alert.addButtonWithTitle(&NSString::from_str("Done"));
    alert.beginSheetModalForWindow_completionHandler(owner, None);
    Ok(())
}
