//! Deterministic subprocess for the host's native fork, checkpoint, and control test.
use std::{
    fs::OpenOptions,
    io::{self, BufRead, Write},
};
fn respond(id: u64, result: &str) {
    println!(r#"{{"id":{id},"result":{result}}}"#);
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut turn = 0;
    let mut thread = "original";
    for line in io::stdin().lock().lines() {
        let line = line?;
        let Some((_, rest)) = line.split_once("\"id\":") else {
            continue;
        };
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        let id = rest[..digits].parse::<u64>()?;
        if line.contains("\"method\":\"initialize\"") {
            respond(id, "{}");
        } else if line.contains("\"method\":\"thread/start\"") {
            respond(id, r#"{"thread":{"id":"original"},"model":"fixture"}"#);
        } else if line.contains("\"method\":\"thread/fork\"") {
            if !line.contains("\"lastTurnId\":\"turn-1\"")
                || !line.contains("\"threadId\":\"original\"")
            {
                return Err("host requested incorrect checkpoint".into());
            }
            writeln!(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open("actual-forks")?,
                "fork"
            )?;
            thread = "branched";
            respond(
                id,
                r#"{"thread":{"id":"branched","forkedFromId":"original","turns":[]},"model":"fixture"}"#,
            );
        } else if line.contains("\"method\":\"thread/read\"") {
            if thread != "branched"
                || !line.contains(r#""includeTurns":true"#)
                || !line.contains(r#""threadId":"branched""#)
            {
                return Err("fork history request did not target the new child".into());
            }
            writeln!(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open("verified-fork-tails")?,
                "turn-1"
            )?;
            respond(
                id,
                r#"{"thread":{"id":"branched","forkedFromId":"original","turns":[{"id":"turn-1","status":"completed"}]}}"#,
            );
        } else if line.contains("\"method\":\"thread/settings/update\"") {
            if !line.contains(&format!(r#""params":{{"threadId":"{thread}"}}"#)) {
                return Err("expected an empty settings probe on the current thread".into());
            }
            respond(id, "{}");
        } else if line.contains("\"method\":\"model/list\"") {
            respond(
                id,
                r#"{"data":[{"model":"fixture","displayName":"Fixture","inputModalities":["text"]}]}"#,
            );
        } else if line.contains("\"method\":\"collaborationMode/list\"") {
            respond(id, r#"{"data":[]}"#);
        } else if line.contains("\"method\":\"turn/start\"") {
            turn += 1;
            respond(id, &format!(r#"{{"turn":{{"id":"turn-{turn}"}}}}"#));
            println!(r#"{{"method":"account/rateLimits/updated","params":{{"rateLimits":{{}}}}}}"#);
            println!(
                r#"{{"method":"item/agentMessage/delta","params":{{"itemId":"msg-{turn}","delta":"Answer {turn}"}}}}"#
            );
            println!(
                r#"{{"method":"turn/completed","params":{{"turn":{{"id":"turn-{turn}","status":"completed"}}}}}}"#
            );
        } else if line.contains("\"method\":\"mcpServerStatus/list\"") {
            respond(id, r#"{"data":[]}"#);
            writeln!(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open("actual-inspections")?,
                "inspect"
            )?;
        } else {
            return Err(format!("unexpected request id {id}").into());
        }
        io::stdout().flush()?;
    }
    Ok(())
}
