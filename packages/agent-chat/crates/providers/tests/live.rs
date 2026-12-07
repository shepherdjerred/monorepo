//! Paid live acceptance. Run explicitly, one host/provider at a time.
use agent_chat_providers::{Command, Event, Registry};
use anyhow::{Context, Result, bail, ensure};
use std::time::Duration;
use tempfile::tempdir;

#[tokio::test]
#[ignore = "one real subscription turn and one local native checkpoint fork"]
async fn native_checkpoint() -> Result<()> {
    use agent_chat_core::ChatEvent;
    use agent_chat_providers::Input;
    let provider = std::env::var("AGENT_CHAT_TEST_PROVIDER")?;
    ensure!(provider == "codex", "checkpoint provider required");
    let cwd = tempdir()?;
    ensure!(
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(cwd.path())
            .status()?
            .success(),
        "failed to create isolated workspace"
    );
    let registry = Registry::discover();
    let mut source = registry.start(&provider, cwd.path(), None).await?;
    let (session,turn)=tokio::time::timeout(Duration::from_secs(120),async {
        let mut session=None;
        let mut checkpoint=None;
        let mut answer=String::new();
        let mut steer=false;
        let mut done=false;
        while let Some(event)=source.events.recv().await{
            match event{
                Event::Ready{session_id}=>{ensure!(session.is_none(),"duplicate ready");session=Some(session_id);
                    source.commands.send(Command::Prompt{text:"Reply with exactly PONG. Do not call tools, inspect files, or perform any other action.".into()}).await?;}
                Event::Rich{event:ChatEvent::ProviderTurn{id}}=>{
                    if checkpoint.is_none() && provider=="codex"{source.commands.send(Command::Steer{id:"check".into(),expected_turn:id.clone(),parts:vec![Input::Text{text:"Keep the original request. Reply with PONG only.".into()}]}).await?;}
                    checkpoint=Some(id);
                }
                Event::ControlResult{id,error}=>{ensure!(error.is_none(),"steer rejected: {}",error.unwrap_or_default());ensure!(id=="check","wrong control");steer=true;}
                Event::Text{text}=>answer.push_str(&text),
                Event::Done=>done=true,
                Event::ConnectionLost{message}|Event::Error{message}|Event::CommandRejected{message,..}=>bail!("{message}"),
                Event::Request{..}|Event::Tool{..}=>bail!("unexpected action in no-tool turn"),
                Event::Closed=>bail!("source closed"),
                _=>{}
            }
            if done && (provider!="codex" || steer){
                ensure!(answer.trim().trim_matches(['.','`']).eq_ignore_ascii_case("PONG"),"unexpected provider reply ({} bytes)",answer.len());
                return Ok((session.context("missing native session")?,checkpoint.context("missing fork checkpoint")?))
            }
        }
        bail!("source closed during checkpoint test")
    }).await.context("native turn timed out")??;
    source.commands.send(Command::Close).await?;
    while source.events.recv().await.is_some() {}
    let mut child = registry
        .start_fork(&provider, cwd.path(), &session, &turn)
        .await?;
    let result = tokio::time::timeout(Duration::from_secs(60), async {
        while let Some(event) = child.events.recv().await {
            match event {
                Event::Ready { session_id } => {
                    ensure!(session_id != session, "fork reused the parent session");
                    return Ok(());
                }
                Event::ConnectionLost { message } | Event::Error { message } => bail!("{message}"),
                _ => {}
            }
        }
        bail!("fork did not open")
    })
    .await?;
    let _ = child.commands.send(Command::Close).await;
    while child.events.recv().await.is_some() {}
    result
}

#[tokio::test]
#[ignore = "requires a local provider with an existing sign-in"]
async fn negotiated_controls() -> Result<()> {
    use agent_chat_core::{ChatEvent, ControlAction};
    let provider = std::env::var("AGENT_CHAT_TEST_PROVIDER")?;
    let cwd = tempdir()?;
    ensure!(
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(cwd.path())
            .status()?
            .success(),
        "isolated Git setup failed"
    );
    let mut session = Registry::discover()
        .start(&provider, cwd.path(), None)
        .await?;
    let check=tokio::time::timeout(Duration::from_secs(65),async {
        let mut caps=agent_chat_core::SessionCapabilities::default();
        let mut ready=false;
        let mut checks=vec![];
        let mut issued=false;
        while let Some(event)=session.events.recv().await{
            match event{
                Event::Ready{..}=>ready=true,
                Event::Rich{event:ChatEvent::Capabilities{capabilities}}=>caps=capabilities,
                Event::Rich{event:ChatEvent::Activity{item}} if item.kind==agent_chat_core::ActivityKind::Mcp=>println!("MCP inventory {}",item.status),
                Event::ControlResult{id,error}=>{ensure!(error.is_none(),"{id} rejected: {}",error.unwrap_or_default());checks.retain(|c|c!=&id);if checks.is_empty(){return Ok(())}}
                Event::Error{message}|Event::CommandRejected{message,..}|Event::ConnectionLost{message}=>bail!("{message}"),
                _=>{}
            }
            if ready && !issued && !caps.options.is_empty()
                && (provider!="codex" || ["model","approvalPolicy","approvalsReviewer","sandboxPolicy"].iter().all(|id|caps.options.iter().any(|o|o.id==*id)))
                && (provider!="claude" || caps.options.iter().any(|o|o.id=="effort")){
                println!("{provider}: options {:?}, commands {}, MIME {:?}, compact {}, steer {}, fork {}, MCP {}",caps.options.iter().map(|o|(&o.label,o.choices.len())).collect::<Vec<_>>(),caps.commands.len(),caps.attachments,caps.compact,caps.steer,caps.fork,caps.mcp);
                let select=caps.options.iter().find(|o|!o.value.is_empty() && o.choices.iter().any(|c|c.id==o.value)).context("no current selectable setting")?;
                let mut actions=vec![("set",ControlAction::SetOption{id:select.id.clone(),value:select.value.clone()})];
                if caps.mcp{actions.push(("mcp",ControlAction::InspectMcp));}
                for (name,action) in actions{checks.push(name.to_owned());session.commands.send(Command::Control{id:name.into(),action}).await?;}
                issued=true;
            }
        }
        bail!("provider closed during capability discovery")
    }).await.context("timed out discovering native controls");
    let _ = session.commands.send(Command::Close).await;
    while session.events.recv().await.is_some() {}
    check?
}

#[tokio::test]
#[ignore = "requires a signed-in provider and explicit live acceptance"]
async fn signed_in_conversation() -> Result<()> {
    let provider = std::env::var("AGENT_CHAT_TEST_PROVIDER")?;
    let workspace = tempdir()?;
    let git = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(workspace.path())
        .status()?;
    ensure!(git.success(), "could not initialize isolated checkout");
    let mut session = Registry::discover()
        .start(&provider, workspace.path(), None)
        .await?;
    let result = tokio::time::timeout(Duration::from_secs(145), async {
        let mut answer = String::new();
        let mut ready = false;
        while let Some(event) = session.events.recv().await {
            match event {
                Event::Ready { .. } => {
                    ensure!(!ready, "duplicate ready");
                    ready = true;
                    session.commands.send(Command::Prompt{text:"Reply with exactly PONG. Do not call tools, inspect files, or perform any other action.".into()}).await?;
                }
                Event::Text{text} => answer.push_str(&text),
                Event::Capabilities{..} | Event::Rich{..} | Event::UsageChanged => {},
                Event::ControlResult{error:Some(error),..} => bail!("{error}"),
                Event::ControlResult{error:None,..}=>{},
                Event::Tool { .. } | Event::Request { .. } | Event::RequestWithdrawn { .. } => bail!("unexpected tool or approval in a text-only acceptance check"),
                Event::Done => {ensure!(answer.trim().trim_matches(['.','\u{0060}']).eq_ignore_ascii_case("PONG"), "unexpected live response ({} bytes)",answer.len());return Ok(());}
                Event::Error {message} | Event::ConnectionLost {message} | Event::CommandRejected {message, ..} => bail!("{message}"),
                Event::Closed => break,
            }
        }
        bail!("provider closed before replying")
    }).await.context("provider turn timed out");
    let _ = session.commands.send(Command::Close).await;
    while session.events.recv().await.is_some() {}
    result?
}
