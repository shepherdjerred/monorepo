//! Platform desktop entry points.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

#[cfg(all(target_os = "macos", not(test)))]
mod macos;
#[cfg(all(target_os = "macos", test))]
pub mod macos;
#[cfg(windows)]
mod windows;
#[cfg(all(windows, feature = "winui"))]
mod winui;

#[cfg(target_os = "macos")]
fn main() -> std::process::ExitCode {
    macos::run()
}
#[cfg(windows)]
fn main() -> std::process::ExitCode {
    let args = std::env::args_os().skip(1);
    #[cfg(feature = "winui")]
    let args = {
        let mut args = args.peekable();
        if args.next_if(|arg| arg == "--classic").is_none() {
            return winui::run(args);
        }
        args
    };
    windows::run(args)
}
#[cfg(not(any(target_os = "macos", windows)))]
fn main() -> std::process::ExitCode {
    eprintln!(
        "The Agent Chat desktop client runs on macOS and Windows. Run agent-chat-host to host sessions on this platform."
    );
    std::process::ExitCode::FAILURE
}
