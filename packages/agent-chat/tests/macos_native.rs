//! AppKit requires a main-thread process for window and menu acceptance.
#[cfg(target_os = "macos")]
#[path = "../src/macos.rs"]
pub mod macos;

#[cfg(target_os = "macos")]
fn main() {
    let _application_entry = macos::run;
    macos::smoke::verify();
}

#[cfg(not(target_os = "macos"))]
fn main() {}
