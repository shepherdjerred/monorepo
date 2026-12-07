//! Real AppKit needs the process main thread. This test keeps its window offscreen.
#[cfg(target_os = "macos")]
#[path = "../src/macos/chat.rs"]
mod chat;
#[cfg(target_os = "macos")]
#[path = "../src/macos/controls.rs"]
#[expect(unsafe_code, reason = "stock AppKit target-action wrappers")]
mod controls;

#[cfg(target_os = "macos")]
#[path = "native_chat/acceptance.rs"]
mod acceptance;

#[cfg(target_os = "macos")]
fn main() {
    acceptance::run();
}

#[cfg(not(target_os = "macos"))]
fn main() {}
