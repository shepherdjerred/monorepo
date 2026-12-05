//! Stock AppKit form actions must run on the process main thread.
#[cfg(target_os = "macos")]
#[path = "native_forms/acceptance.rs"]
mod acceptance;
#[cfg(target_os = "macos")]
#[path = "../src/macos/controls.rs"]
#[expect(
    unsafe_code,
    reason = "AppKit target/action bridge shared with the application"
)]
#[expect(dead_code, reason = "this fixture renders only the forms")]
mod controls;
#[cfg(target_os = "macos")]
#[path = "../src/macos/forms.rs"]
mod forms;

#[cfg(target_os = "macos")]
fn main() -> Result<(), String> {
    acceptance::run()
}

#[cfg(not(target_os = "macos"))]
fn main() {}
