//! Inspect the file payload on the worker before attempting a bounded upload.
use agent_chat_protocol::MAX_ATTACHMENT_BYTES;
use std::{io::Read, path::Path};

/// Read a regular user-selected attachment within the host upload limit.
pub fn read(path: &Path) -> Result<(String, Vec<u8>), String> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("File has no displayable name.")?;
    let file = std::fs::File::open(path).map_err(|e| format!("Cannot open {name}: {e}"))?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("Choose a regular file to attach.".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_ATTACHMENT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Cannot read {name}: {e}"))?;
    Ok((name.to_owned(), bytes))
}

pub(super) fn mime(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err("This attachment exceeds the 16 MiB limit.".into());
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Ok("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Ok("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Ok("image/webp")
    } else if bytes.starts_with(b"%PDF-") {
        Ok("application/pdf")
    } else if !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok() {
        Ok("text/plain")
    } else {
        Err("Choose a supported image, PDF, or UTF-8 text file.".into())
    }
}
