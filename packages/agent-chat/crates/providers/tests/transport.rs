use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use agent_chat_providers::{AcpProvider, Command, Event, Registry};
use anyhow::{Context, Result, bail, ensure};

#[tokio::test]
async fn isolated_process_drains_pipes_and_reports_bad_frames() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let name = format!("fixture{}", std::env::consts::EXE_SUFFIX);
    let executable = temp.path().join(name);
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/peer.rs");
    let status = std::process::Command::new("rustc")
        .arg(source)
        .args(["-o"])
        .arg(&executable)
        .status()?;
    ensure!(
        status.success(),
        "could not compile deterministic ACP fixture"
    );
    for mode in ["chat", "bad-json", "oversized"] {
        tokio::time::timeout(
            Duration::from_secs(15),
            verify(&executable, temp.path(), mode),
        )
        .await??;
    }
    Ok(())
}

async fn verify(executable: &Path, cwd: &Path, mode: &str) -> Result<()> {
    let registry = Registry::discover().with_acp(AcpProvider {
        id: "fixture".into(),
        name: "Fixture".into(),
        command: executable.into(),
        args: vec![mode.into()],
    })?;
    let mut session = registry.start("fixture", cwd, None).await?;
    if mode == "chat" {
        session
            .commands
            .send(Command::Prompt {
                text: "test".into(),
            })
            .await?;
        ensure!(
            matches!(
                session.events.recv().await,
                Some(Event::Capabilities { .. })
            ),
            "missing configuration discovery"
        );
        ensure!(
            matches!(
                session.events.recv().await,
                Some(Event::Rich {
                    event: agent_chat_core::ChatEvent::Capabilities { .. }
                })
            ),
            "missing session capabilities"
        );
        ensure!(
            matches!(session.events.recv().await,Some(Event::Ready{session_id}) if session_id=="fixture"),
            "expected ready"
        );
        ensure!(
            matches!(session.events.recv().await,Some(Event::Text{text}) if text=="🙂"),
            "fragmented UTF-8 reply"
        );
        ensure!(
            matches!(session.events.recv().await, Some(Event::Done)),
            "missing completion"
        );
        session.commands.send(Command::Close).await?;
    } else {
        let event = session.events.recv().await.context("missing failure")?;
        if !matches!(event, Event::ConnectionLost { .. }) {
            bail!("expected transport failure, got {event:?}");
        }
    }
    ensure!(
        matches!(session.events.recv().await, Some(Event::Closed)),
        "missing close"
    );
    Ok(())
}
