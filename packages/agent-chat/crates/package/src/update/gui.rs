use anyhow::{Context, Result, ensure};
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::{NSDate, NSRunLoop, NSString};
use std::{
    ffi::CString,
    fs,
    os::unix::ffi::OsStrExt,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};

pub(super) const ID: &str = "com.shepherdjerred.agentchat";
pub(super) const NAME: &str = "Agent Chat.app";

fn matched(path: &Path, test: impl Fn(&NSRunningApplication) -> bool) -> bool {
    let Ok(real) = path.canonicalize() else {
        return false;
    };
    let apps =
        NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(ID));
    (0..apps.count()).any(|index| {
        let app = apps.objectAtIndex(index);
        app.bundleURL()
            .and_then(|u| u.path())
            .and_then(|s| fs::canonicalize(s.to_string()).ok())
            .as_ref()
            == Some(&real)
            && test(&app)
    })
}

/// Ask the normal delegate to save its restore state. A veto never escalates.
pub(super) fn close(path: &Path) -> Result<bool> {
    if !matched(path, |app| !app.isTerminated()) {
        return Ok(false);
    }
    ensure!(
        !matched(path, |app| !app.isTerminated() && !app.terminate()),
        "the GUI declined to quit; its installed bundle was preserved"
    );
    wait(
        || !matched(path, |app| !app.isTerminated()),
        "GUI did not finish saving state and exiting",
    )?;
    Ok(true)
}

fn wait(condition: impl Fn() -> bool, message: &str) -> Result<()> {
    let start = Instant::now();
    while !condition() {
        ensure!(start.elapsed() < Duration::from_secs(15), "{message}");
        NSRunLoop::mainRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.05));
    }
    Ok(())
}

pub(super) fn open(path: &Path) -> Result<()> {
    crate::run(Command::new("/usr/bin/open").arg("-n").arg(path))?;
    wait(
        || matched(path, |app| app.isFinishedLaunching() && !app.isTerminated()),
        "updated GUI did not finish launching",
    )
}

pub(super) fn open_if_needed(path: &Path) -> Result<()> {
    if !matched(path, |app| !app.isTerminated()) {
        open(path)?;
    }
    Ok(())
}
pub(super) fn running(path: &Path) -> bool {
    matched(path, |app| !app.isTerminated())
}

pub(super) fn copy(from: &Path, to: &Path) -> Result<()> {
    crate::run(Command::new("/usr/bin/ditto").arg(from).arg(to))
}

pub(super) fn verify(path: &Path) -> Result<()> {
    ensure!(
        fs::symlink_metadata(path)?.is_dir(),
        "expected an app bundle directory at {}",
        path.display()
    );
    let id = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(path.join("Contents/Info.plist"))
        .output()?;
    ensure!(
        id.status.success() && std::str::from_utf8(&id.stdout)?.trim() == ID,
        "unrelated bundle at {}",
        path.display()
    );
    crate::run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(path),
    )
}

pub(super) fn exchange(staged: &Path, installed: &Path) -> Result<()> {
    if installed.try_exists()? {
        let from = CString::new(staged.as_os_str().as_bytes())?;
        let to = CString::new(installed.as_os_str().as_bytes())?;
        // SAFETY: both C strings live through Darwin's atomic name exchange.
        #[expect(unsafe_code, reason = "use Darwin's atomic pathname exchange")]
        let status = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) };
        ensure!(
            status == 0,
            "exchange installed GUI: {}",
            std::io::Error::last_os_error()
        );
    } else {
        fs::rename(staged, installed).context("install first GUI")?;
    }
    Ok(())
}
