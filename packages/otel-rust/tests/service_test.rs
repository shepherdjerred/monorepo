//! The runner that other crates start their binaries with.
#![cfg(unix)]

use std::error::Error;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};

use otel_rust::testing::Service;

/// A stand-in for a service binary.
fn script(dir: &Path, name: &str, body: &str) -> std::io::Result<PathBuf> {
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n"))?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
    Ok(path)
}

/// One test, because a process started while a script is still open for writing
/// inherits the open file, and running that script then fails as busy.
#[test]
fn a_service_reports_its_own_port_or_its_early_exit() -> Result<(), Box<dyn Error>> {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(std::process::id().to_string());
    std::fs::create_dir_all(&dir)?;
    let listening = script(
        &dir,
        "listening",
        "[ \"$PORT\" = 0 ] || exit 1\necho \"demo listening addr=$HOST:4321\"\nexec sleep 60",
    )?;
    let dying = script(&dir, "dying", "echo 'demo cannot start' >&2\nexit 7")?;

    let service = Service::start(&listening, "http://127.0.0.1:1", &[])?;
    assert_eq!(service.addr().to_string(), "127.0.0.1:4321");

    let Err(error) = Service::start(&dying, "http://127.0.0.1:1", &[]) else {
        return Err("a dead service started".into());
    };
    assert!(error.to_string().contains("exit status: 7"), "{error}");
    std::fs::remove_dir_all(dir)?;
    Ok(())
}
