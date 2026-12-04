//! Standalone child compiled by the host integration test. This fixture speaks
//! only the compact JSON frames in the scripted interaction below.
use std::{
    fs::OpenOptions,
    io::{self, BufRead, Write},
};

fn response(id: u64, result: &str) {
    println!(r#"{{"jsonrpc":"2.0","id":{id},"result":{result}}}"#);
}

fn command_event(update: &str, status: &str) {
    println!(
        r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"fixture-session","update":{{"sessionUpdate":"{update}","toolCallId":"background-command","kind":"execute","title":"Background command","status":"{status}"}}}}}}"#
    );
}

fn background_child() -> io::Result<()> {
    use std::time::{Duration, Instant};
    writeln!(
        OpenOptions::new()
            .create(true)
            .append(true)
            .open("background-child.started")?,
        "{}",
        std::process::id()
    )?;
    let deadline = Instant::now() + Duration::from_secs(180);
    while !std::path::Path::new("gate-command.release").exists() {
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "command was never released",
            ));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    std::fs::write(
        "background-child.finished",
        format!("{}\n", std::process::id()),
    )
}

// These two turns expose their progress outside the host so a test can prove
// the queue advanced while no daemon was available to serve its event stream.
fn gated_turn(line: &str, id: u64) -> Result<bool, Box<dyn std::error::Error>> {
    let Some(name) = ["gate-first", "gate-second", "gate-command"]
        .into_iter()
        .find(|name| line.contains(name))
    else {
        return Ok(false);
    };
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(format!("{name}.started"))?;
    writeln!(log, "{}", std::process::id())?;
    if name == "gate-command" {
        let mut child = std::process::Command::new(std::env::current_exe()?)
            .arg("--background-child")
            .stdin(std::process::Stdio::null())
            .spawn()?;
        command_event("tool_call", "in_progress");
        std::thread::spawn(move || {
            let status = if child.wait().is_ok_and(|s| s.success()) {
                "completed"
            } else {
                "failed"
            };
            command_event("tool_call_update", status);
            let _ = io::stdout().flush();
        });
    } else if name == "gate-first" {
        let release = format!("{name}.release");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(180);
        while !std::path::Path::new(&release).exists() {
            if std::time::Instant::now() > deadline {
                return Err("test did not release this turn".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
    println!(
        r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"fixture-session","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"Finished {name}"}}}}}}}}"#
    );
    response(id, r#"{"stopReason":"end_turn"}"#);
    io::stdout().flush()?;
    Ok(true)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--background-child") {
        return Ok(background_child()?);
    }
    let mut pending = None;
    for line in io::stdin().lock().lines() {
        let line = line?;
        let id = line.split_once("\"id\":").and_then(|(_, rest)| {
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            rest[..digits].parse::<u64>().ok()
        });
        if line.contains("\"method\":\"initialize\"") {
            response(
                id.ok_or("initialize missing id")?,
                r#"{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}"#,
            );
        } else if line.contains("\"method\":\"session/new\"")
            || line.contains("\"method\":\"session/load\"")
        {
            response(
                id.ok_or("session missing id")?,
                r#"{"sessionId":"fixture-session","models":{"availableModels":[{"modelId":"fixture-model"}]},"modes":{"availableModes":[{"id":"plan"}]}}"#,
            );
        } else if line.contains("\"method\":\"session/set_model\"")
            || line.contains("\"method\":\"session/set_mode\"")
        {
            let selected = if line.contains("\"modelId\":\"fixture-model\"") {
                "model"
            } else if line.contains("\"modeId\":\"plan\"") {
                "mode"
            } else {
                return Err("unexpected selection".into());
            };
            let mut choices = OpenOptions::new()
                .create(true)
                .append(true)
                .open("fixture-options")?;
            writeln!(choices, "{selected}")?;
            if selected == "model" && std::path::Path::new("reject-saved-model").exists() {
                let id = id.ok_or("missing control id")?;
                println!(
                    r#"{{"jsonrpc":"2.0","id":{id},"error":{{"code":-32602,"message":"model retired"}}}}"#
                );
                io::stdout().flush()?;
                continue;
            }
            response(id.ok_or("set option missing id")?, "{}");
        } else if line.contains("\"method\":\"session/prompt\"") {
            if line.contains("Windows UI acceptance") {
                for line in 1..=75 {
                    println!(
                        r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"fixture-session","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"Review line {line}: checking the project.\n"}}}}}}}}"#
                    );
                }
                println!("{}", r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fixture-session","update":{"sessionUpdate":"tool_call","toolCallId":"fixture-edit","kind":"edit","title":"Update pairing copy","status":"completed","content":[{"type":"diff","path":"src/pairing.rs","oldText":"Request a code","newText":"Request a pairing code"},{"type":"diff","path":"src/help.rs","oldText":"Enter code","newText":"Enter your new code"}]}}}"#);
            }
            if line.contains("source-one") || line.contains("source-two") {
                let mut inputs = OpenOptions::new().create(true).append(true).open("received-batches")?;
                writeln!(inputs, "{line}")?;
                response(id.ok_or("missing batch id")?, r#"{"stopReason":"end_turn"}"#);
                io::stdout().flush()?;
                continue;
            }
            if gated_turn(&line, id.ok_or("prompt missing id")?)? {
                continue;
            }
            pending = Some(id.ok_or("prompt missing id")?);
            let mut calls = OpenOptions::new()
                .create(true)
                .append(true)
                .open("fixture-prompts")?;
            writeln!(calls, "prompt")?;
            println!(
                "{}",
                r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fixture-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Checking the project."}}}}"#
            );
            println!(
                "{}",
                r#"{"jsonrpc":"2.0","id":"permission","method":"session/request_permission","params":{"sessionId":"fixture-session","toolCall":{"title":"Edit the project?"},"options":[{"optionId":"deny","name":"Deny","kind":"reject_once"}]}}"#
            );
        } else if line.contains("\"id\":\"permission\"") {
            writeln!(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open("fixture-answers")?,
                "{}",
                std::process::id()
            )?;
            if !line.contains("\"optionId\":\"deny\"") {
                return Err("expected denial".into());
            }
            println!(
                "{}",
                r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fixture-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Edit declined."}}}}"#
            );
            response(
                pending.take().ok_or("no prompt")?,
                r#"{"stopReason":"end_turn"}"#,
            );
            println!(
                "{}",
                r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fixture-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Background report."}}}}"#
            );
        }
        io::stdout().flush()?;
    }
    Ok(())
}
