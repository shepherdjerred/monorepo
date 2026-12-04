//! A bounded, fixed-file payload in a PE overlay. Authenticode may append its
//! certificate table after the overlay and zero-pad the image to 8 bytes.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};

pub(super) const BINARIES: [&str; 5] = [
    "AgentChat.exe",
    "agent-chat-host.exe",
    "agent-chat-worker.exe",
    "agent-chatctl.exe",
    "agent-chat-package.exe",
];
const MAGIC: &[u8; 16] = b"AGENTCHATSETUP01";
const LIMIT: u64 = 16 * 1024;

#[derive(Serialize, Deserialize)]
struct Entry {
    bytes: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
pub(super) struct Manifest {
    pub(super) signed: bool,
    entries: [Entry; BINARIES.len()],
}

pub(super) fn hash(reader: &mut impl Read) -> Result<String> {
    let mut digest = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            return Ok(hex::encode(digest.finalize()));
        }
        digest.update(&buffer[..n]);
    }
}

impl Manifest {
    pub(super) fn read(dir: &Path) -> Result<Self> {
        Ok(serde_json::from_slice(&fs::read(
            dir.join("manifest.json"),
        )?)?)
    }
    pub(super) fn id(&self) -> Result<String> {
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(self)?)))
    }
    pub(super) fn verify(&self, dir: &Path) -> Result<()> {
        for (name, entry) in BINARIES.iter().zip(&self.entries) {
            let path = dir.join(name);
            ensure!(
                fs::symlink_metadata(&path)?.is_file(),
                "invalid file {name}"
            );
            let mut f = File::open(&path)?;
            ensure!(
                f.metadata()?.len() == entry.bytes && hash(&mut f)? == entry.sha256,
                "checksum mismatch for {name}"
            );
        }
        Ok(())
    }
}

pub(super) fn bundle(stub: &Path, dir: &Path, setup: &Path, signed: bool) -> Result<()> {
    let mut output = File::create_new(setup)?;
    io::copy(&mut File::open(stub)?, &mut output)?;
    let mut entries = Vec::with_capacity(BINARIES.len());
    for name in BINARIES {
        let mut source = File::open(dir.join(name))?;
        let sha256 = hash(&mut source)?;
        source.rewind()?;
        let bytes = io::copy(&mut source, &mut output)?;
        entries.push(Entry { bytes, sha256 });
    }
    let manifest = Manifest {
        signed,
        entries: entries
            .try_into()
            .map_err(|_| anyhow::anyhow!("missing payload"))?,
    };
    let bytes = serde_json::to_vec(&manifest)?;
    output.write_all(&bytes)?;
    output.write_all(&(bytes.len() as u64).to_le_bytes())?;
    output.write_all(MAGIC)?;
    output.sync_all()?;
    Ok(())
}

fn at<const N: usize>(file: &mut File, offset: u64) -> Result<[u8; N]> {
    file.seek(SeekFrom::Start(offset))?;
    let mut result = [0; N];
    file.read_exact(&mut result)?;
    Ok(result)
}

fn pe_end(f: &mut File) -> Result<u64> {
    let length = f.metadata()?.len();
    ensure!(at::<2>(f, 0)? == *b"MZ", "expected a Windows executable");
    let header = u64::from(u32::from_le_bytes(at(f, 0x3c)?));
    ensure!(at::<4>(f, header)? == *b"PE\0\0", "invalid Windows image");
    let optional = header + 24;
    let directories = match u16::from_le_bytes(at(f, optional)?) {
        0x10b => optional + 96,
        0x20b => optional + 112,
        _ => anyhow::bail!("unknown Windows optional header"),
    };
    // IMAGE_DIRECTORY_ENTRY_SECURITY contains a file offset, not an RVA.
    let cert = directories + 4 * 8;
    let offset = u64::from(u32::from_le_bytes(at(f, cert)?));
    let size = u64::from(u32::from_le_bytes(at(f, cert + 4)?));
    if size == 0 {
        return Ok(length);
    }
    ensure!(offset + size == length, "invalid Authenticode table");
    Ok(offset)
}

pub(super) fn inspect(f: &mut File) -> Result<Option<(u64, Manifest)>> {
    let end = pe_end(f)?;
    for padding in 0..8 {
        let Some(footer) = end.checked_sub(24 + padding) else {
            continue;
        };
        if at::<16>(f, footer + 8)? != *MAGIC {
            continue;
        }
        let size = u64::from_le_bytes(at(f, footer)?);
        ensure!(
            size <= LIMIT && size <= footer,
            "invalid installer manifest size"
        );
        let manifest_at = footer - size;
        f.seek(SeekFrom::Start(manifest_at))?;
        let manifest: Manifest = serde_json::from_reader(f.take(size))?;
        let start = manifest
            .entries
            .iter()
            .try_fold(manifest_at, |start, entry| {
                start
                    .checked_sub(entry.bytes)
                    .context("invalid payload length")
            })?;
        return Ok(Some((start, manifest)));
    }
    Ok(None)
}

pub(super) fn extract(f: &mut File, start: u64, manifest: &Manifest, dir: &Path) -> Result<()> {
    f.seek(SeekFrom::Start(start))?;
    for (name, entry) in BINARIES.iter().zip(&manifest.entries) {
        let mut output = File::create_new(dir.join(name))?;
        ensure!(
            io::copy(&mut f.take(entry.bytes), &mut output)? == entry.bytes,
            "incomplete {name}"
        );
        output.sync_all()?;
    }
    manifest.verify(dir)?;
    fs::write(dir.join("manifest.json"), serde_json::to_vec(manifest)?)?;
    fs::write(dir.join("build-id"), manifest.id()?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn stub(dir: &Path) -> Result<std::path::PathBuf> {
        let mut image = [0u8; 1024];
        image[..2].copy_from_slice(b"MZ");
        image[0x3c..0x40].copy_from_slice(&128u32.to_le_bytes());
        image[128..132].copy_from_slice(b"PE\0\0");
        image[152..154].copy_from_slice(&0x20bu16.to_le_bytes());
        let path = dir.join("stub.exe");
        fs::write(&path, image)?;
        Ok(path)
    }
    #[test]
    fn standalone_installer_finds_and_verifies_each_executable_with_or_without_authenticode()
    -> Result<()> {
        let dir = tempfile::tempdir()?;
        let stub = stub(dir.path())?;
        assert!(inspect(&mut File::open(&stub)?)?.is_none());
        for name in BINARIES {
            fs::write(dir.path().join(name), name)?;
        }
        for signed in [false, true] {
            let setup = dir.path().join(format!("setup-{signed}.exe"));
            bundle(&stub, dir.path(), &setup, signed)?;
            if signed {
                let mut file = fs::OpenOptions::new().read(true).write(true).open(&setup)?;
                let len = file.seek(SeekFrom::End(0))?;
                let aligned = len.next_multiple_of(8);
                file.write_all(&vec![0; usize::try_from(aligned - len)?])?;
                file.write_all(&[0; 80])?;
                file.seek(SeekFrom::Start(152 + 112 + 4 * 8))?;
                file.write_all(&u32::try_from(aligned)?.to_le_bytes())?;
                file.write_all(&80u32.to_le_bytes())?;
            }
            let mut image = fs::OpenOptions::new().read(true).write(true).open(&setup)?;
            let (start, manifest) = inspect(&mut image)?.context("missing manifest")?;
            let destination = tempfile::tempdir()?;
            extract(&mut image, start, &manifest, destination.path())?;
            let stored = Manifest::read(destination.path())?;
            assert_eq!(stored.signed, signed);
            assert_eq!(
                stored.id()?,
                fs::read_to_string(destination.path().join("build-id"))?
            );
            // Image metadata and appended certificate remain intact when corrupting a payload.
            image.seek(SeekFrom::Start(start))?;
            image.write_all(b"!")?;
            assert!(extract(&mut image, start, &manifest, tempfile::tempdir()?.path()).is_err());
        }
        Ok(())
    }
}
