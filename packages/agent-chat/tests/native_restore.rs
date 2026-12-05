//! A private HTTPS coordinator and separate AppKit processes exercise a real relaunch.
#[cfg(target_os = "macos")]
#[path = "native_restore/coordinator.rs"]
mod coordinator;
#[cfg(target_os = "macos")]
#[path = "../src/macos.rs"]
pub mod macos;

#[cfg(target_os = "macos")]
fn main() {
    let _entry = macos::run;
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).is_some_and(|s| s == "--child") {
        let phase = args[2].to_str().expect("fixture phase");
        macos::restore_test::child(
            phase,
            std::path::Path::new(&args[3]),
            args.get(4).map(std::path::Path::new),
        );
    } else {
        coordinator::run(
            args.iter()
                .position(|s| s == "--screenshots")
                .and_then(|i| args.get(i + 1))
                .map(std::path::Path::new),
        );
    }
}
#[cfg(not(target_os = "macos"))]
fn main() {}
