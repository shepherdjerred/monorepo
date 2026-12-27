//! Release version resolution and repo-relative source location sanitization
//! for Scout desktop error reports.

/// The compiled release identifier sent to Errors.
///
/// Uses `SCOUT_DESKTOP_VERSION` / `VERSION` when set at build time, otherwise
/// `<CARGO_PKG_VERSION>+git.<short-sha>` so reports never collapse onto a fixed
/// `0.1.0`.
pub const RELEASE_VERSION: &str = env!("SCOUT_DESKTOP_RELEASE");

/// Resolve the release string from an optional explicit version, package
/// version, and optional git commit SHA.
#[must_use]
pub fn resolve_release(
    override_version: Option<&str>,
    pkg_version: &str,
    git_sha: Option<&str>,
) -> String {
    if let Some(version) = override_version.map(str::trim).filter(|v| !v.is_empty()) {
        return version.to_owned();
    }
    match git_sha.map(str::trim).filter(|sha| !sha.is_empty()) {
        Some(sha) => format!("{pkg_version}+git.{sha}"),
        None => pkg_version.to_owned(),
    }
}

/// Extract a repo-relative crate source path (e.g.
/// `crates/scout-client-app/src/main.rs:250:13`) while discarding any leading
/// user or build-host filesystem prefix. Returns `None` for non-crate paths.
#[must_use]
pub fn sanitize_source_location(raw: &str) -> Option<String> {
    let normalized = raw.replace('\\', "/");
    let marker = "crates/";
    let index = normalized.find(marker)?;
    let relative = &normalized[index..];
    let file_part = relative.split(':').next()?;
    let is_rust = std::path::Path::new(file_part)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("rs"));
    if is_rust && !relative.contains("..") {
        Some(relative.to_owned())
    } else {
        None
    }
}

/// Sanitize a Sentry stack frame's `filename` and `abs_path` in place, keeping only a
/// repo-relative crate path (`crates/.../*.rs`).
pub fn sanitize_frame_location(frame: &mut sentry::protocol::Frame) {
    frame.filename = frame
        .filename
        .as_deref()
        .and_then(sanitize_source_location)
        .or_else(|| frame.abs_path.as_deref().and_then(sanitize_source_location));
    frame.abs_path = None;
}

#[cfg(test)]
mod tests {
    use sentry::protocol::{Event, Exception, Frame, Stacktrace};

    use super::{RELEASE_VERSION, resolve_release, sanitize_source_location};
    use crate::diagnostics::{
        DiagnosticCategory, DiagnosticEvent, DiagnosticLevel, DiagnosticOutcome,
    };
    use crate::reporting::{ReportingProcess, client_options, report_message, scrub_event};
    use crate::settings::SendGate;

    #[test]
    fn release_version_uses_override_or_git_sha_instead_of_fixed_zero_one_zero() {
        assert_eq!(
            resolve_release(Some("1.4.2"), "0.1.0", Some("abcdef1234")),
            "1.4.2"
        );
        assert_eq!(
            resolve_release(None, "0.1.0", Some("abcdef1234")),
            "0.1.0+git.abcdef1234"
        );
        assert_eq!(resolve_release(None, "0.1.0", None), "0.1.0");
        let options = client_options("beta", ReportingProcess::Window, SendGate::new(true));
        assert_eq!(options.release.as_deref(), Some(RELEASE_VERSION));
        assert_ne!(RELEASE_VERSION, "0.1.0");
    }

    #[test]
    fn panic_locations_survive_without_leaking_user_paths() -> Result<(), &'static str> {
        let panic_event = DiagnosticEvent::new(
            DiagnosticLevel::Critical,
            DiagnosticCategory::Runtime,
            "panic",
            DiagnosticOutcome::Failed,
        )
        .with_detail(
            "/Users/jerred/git/monorepo/packages/scout-for-lol/packages/desktop/crates/scout-client-app/src/main.rs:250:13",
        );
        assert_eq!(
            report_message(&panic_event),
            "panic: crates/scout-client-app/src/main.rs:250:13"
        );
        assert_eq!(
            sanitize_source_location(
                "C:\\Users\\alice\\repo\\crates\\scout-client-core\\src\\reporting.rs:42:9"
            )
            .as_deref(),
            Some("crates/scout-client-core/src/reporting.rs:42:9")
        );
        assert_eq!(
            sanitize_source_location("C:\\Users\\alice\\AppData\\scout.db"),
            None
        );

        let mut event = Event::default();
        event.exception.values.push(Exception {
            ty: "panic".to_owned(),
            value: Some(
                "index out of bounds at crates/scout-client-app/src/main.rs:250:13 for Faker#KR1"
                    .to_owned(),
            ),
            stacktrace: Some(Stacktrace {
                frames: vec![Frame {
                    function: Some("scout_client_app::main".to_owned()),
                    filename: None,
                    abs_path: Some(
                        "/Users/jerred/work/crates/scout-client-app/src/main.rs".to_owned(),
                    ),
                    lineno: Some(250),
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..Default::default()
        });
        let scrubbed = scrub_event(&SendGate::new(true), ReportingProcess::Supervisor, event)
            .ok_or("open gate must allow report")?;
        let exception = scrubbed.exception.values.first().ok_or("exception")?;
        assert_eq!(
            exception.value.as_deref(),
            Some("index out of bounds at crates/scout-client-app/src/main.rs:250:13 for <riot-id>")
        );
        let frame = exception
            .stacktrace
            .as_ref()
            .and_then(|st| st.frames.first())
            .ok_or("frame")?;
        assert_eq!(
            frame.filename.as_deref(),
            Some("crates/scout-client-app/src/main.rs")
        );
        assert!(frame.abs_path.is_none());
        Ok(())
    }
}
