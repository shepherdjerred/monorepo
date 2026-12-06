//! Adopt the previous client’s top-left coordinate system on the first AppKit launch.
use objc2::MainThreadMarker;
use objc2_app_kit::{NSScreen, NSWindow, NSWindowController};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use serde_json::Value;

fn legacy_frame(bytes: &[u8], primary_height: f64) -> Option<NSRect> {
    let storage: Value = serde_json::from_slice(bytes).ok()?;
    let placement: Value = serde_json::from_str(storage["nsh.window:main"].as_str()?).ok()?;
    let bounds = &placement["bounds"];
    let x = bounds["origin"]["x"].as_f64()?;
    let y = bounds["origin"]["y"].as_f64()?;
    let width = bounds["size"]["width"].as_f64()?;
    let height = bounds["size"]["height"].as_f64()?;
    (width > 0. && height > 0.).then(|| {
        NSRect::new(
            NSPoint::new(x, primary_height - y - height),
            NSSize::new(width, height),
        )
    })
}

pub(super) fn restore(mtm: MainThreadMarker, window: &NSWindow, controller: &NSWindowController) {
    let name = NSString::from_str("Agent Chat Workspace");
    if !window.setFrameUsingName(&name) {
        let screens = NSScreen::screens(mtm);
        let saved = dirs::data_local_dir().and_then(|root| {
            std::fs::read(root.join("com.shepherdjerred.agentchat/storage.json")).ok()
        });
        if let (Some(primary), Some(bytes)) = (screens.firstObject(), saved)
            && let Some(frame) = legacy_frame(&bytes, primary.frame().size.height)
        {
            let screen = screens
                .iter()
                .find(|s| {
                    let area = s.frame();
                    frame.origin.x >= area.origin.x
                        && frame.origin.x < area.origin.x + area.size.width
                        && frame.origin.y + frame.size.height > area.origin.y
                        && frame.origin.y + frame.size.height <= area.origin.y + area.size.height
                })
                .unwrap_or(primary);
            window.setFrame_display(
                window.constrainFrameRect_toScreen(frame, Some(&screen)),
                false,
            );
        }
    }
    controller.setWindowFrameAutosaveName(&name);
}

#[cfg(test)]
mod tests {
    #[test]
    fn migrates_frame_from_the_old_primary_screen_origin() {
        use super::*;
        let bounds = serde_json::json!({"bounds":{"origin":{"x":40,"y":125},"size":{"width":900,"height":600}}});
        let store = serde_json::json!({"nsh.window:main":bounds.to_string()}).to_string();
        let expected = NSRect::new(NSPoint::new(40., 275.), NSSize::new(900., 600.));
        assert_eq!(legacy_frame(store.as_bytes(), 1000.), Some(expected));
    }
}
