//! What a replay file says about itself: its game, platform, and digest.

use sha2::Digest as _;
use sha2::Sha256;
use std::io::Read as _;
use std::path::Path;
use std::path::PathBuf;

pub(super) fn replay_game_id(path: &Path) -> Option<String> {
    path.file_stem()?
        .to_str()?
        .split(|character: char| !character.is_ascii_digit())
        .filter(|part| part.len() >= 5)
        .max_by_key(|part| part.len())
        .map(str::to_owned)
}

/// The platform a replay filename names, as in the `NA1` of `NA1-123456.rofl`.
///
/// Riot names a match `NA1_123456`, but the upload route carries only the
/// digits. Dropping the prefix leaves the server unable to build the canonical
/// match id it needs to look the game up, so it is recovered here and sent
/// alongside. A stem without one is not an error — the server falls back to the
/// regions the account has registered.
pub(super) fn replay_platform_id(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    let head = stem.split(['-', '_']).next()?;
    let letters = head.chars().take_while(char::is_ascii_alphabetic).count();
    let digits = head.get(letters..)?;
    let shaped = (2..=4).contains(&letters)
        && digits.len() <= 2
        && digits.chars().all(|character| character.is_ascii_digit());
    shaped.then(|| head.to_ascii_uppercase())
}

pub(super) async fn replay_sha256(path: PathBuf) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; 64 * 1024].into_boxed_slice();
        loop {
            let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            hasher.update(&buffer[..count]);
        }
        Ok(hex::encode(hasher.finalize()))
    })
    .await
    .map_err(|error| format!("Replay hashing task failed: {error}"))?
}
