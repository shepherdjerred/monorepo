//! Standalone, credential-free ACP subprocess for pipe and framing tests.
use std::io::{self, BufRead, Write};

fn main() -> io::Result<()> {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let mut input = io::stdin().lock().lines();
    let mut output = io::stdout().lock();
    input.next().transpose()?;
    // More than a typical OS pipe. A host that forgets stderr will deadlock here.
    io::stderr().lock().write_all(&vec![b'x'; 256 * 1024])?;
    match mode.as_str() {
        "bad-json" => writeln!(output, "{{not a frame")?,
        "oversized" => output.write_all(&vec![b'x'; 17 * 1024 * 1024])?,
        _ => {
            writeln!(output, r#"{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{{}}}}}}"#)?;
            output.flush()?;
            input.next().transpose()?;
            writeln!(output, r#"{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"fixture"}}}}"#)?;
            output.flush()?;
            input.next().transpose()?;
            let frame = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"🙂"}}}}"#;
            let bytes = frame.as_bytes();
            let split = frame.find('🙂').ok_or(io::ErrorKind::InvalidData)? + 1;
            output.write_all(&bytes[..split])?;
            output.flush()?;
            output.write_all(&bytes[split..])?;
            writeln!(output)?;
            writeln!(output, r#"{{"jsonrpc":"2.0","id":3,"result":{{"stopReason":"end_turn"}}}}"#)?;
            output.flush()?;
            // Process lives until Close drops the host's writer.
            while input.next().transpose()?.is_some() {}
        }
    }
    Ok(())
}
