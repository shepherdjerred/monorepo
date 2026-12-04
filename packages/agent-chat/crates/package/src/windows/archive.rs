//! A bounded release payload in a PE overlay. Authenticode may append its
//! certificate table after the overlay and zero-pad the image to 8 bytes.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

pub(super) const BINARIES: [&str; 5] = [
    "AgentChat.exe",
    "agent-chat-host.exe",
    "agent-chat-worker.exe",
    "agent-chatctl.exe",
    "agent-chat-package.exe",
];
const LEGACY_MAGIC: &[u8; 16] = b"AGENTCHATSETUP01";
const ASSETS_MAGIC: &[u8; 16] = b"AGENTCHATSETUP02";
const LEGACY_LIMIT: u64 = 16 * 1024;
const ASSETS_LIMIT: u64 = 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Entry {
    bytes: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LegacyManifest {
    signed: bool,
    entries: [Entry; BINARIES.len()],
}

#[derive(Serialize, Deserialize)]
struct Asset {
    path: String,
    #[serde(flatten)]
    entry: Entry,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AssetManifest {
    version: u8,
    signed: bool,
    entries: Vec<Asset>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum Manifest {
    Legacy(LegacyManifest),
    Assets(AssetManifest),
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
        let file = File::open(dir.join("manifest.json"))?;
        ensure!(
            file.metadata()?.len() <= ASSETS_LIMIT,
            "release manifest is too large"
        );
        let manifest: Self = serde_json::from_reader(file)?;
        manifest.validate()?;
        Ok(manifest)
    }
    pub(super) fn id(&self) -> Result<String> {
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(self)?)))
    }

    pub(super) fn signed(&self) -> bool {
        match self {
            Self::Legacy(manifest) => manifest.signed,
            Self::Assets(manifest) => manifest.signed,
        }
    }

    fn entries(&self) -> impl Iterator<Item = (&str, &Entry)> {
        let (legacy, assets) = match self {
            Self::Legacy(manifest) => (&manifest.entries[..], &[][..]),
            Self::Assets(manifest) => (&[][..], &manifest.entries[..]),
        };
        BINARIES.into_iter().zip(legacy).chain(
            assets
                .iter()
                .map(|asset| (asset.path.as_str(), &asset.entry)),
        )
    }

    fn format(&self) -> (&[u8; 16], u64) {
        match self {
            Self::Legacy(_) => (LEGACY_MAGIC, LEGACY_LIMIT),
            Self::Assets(_) => (ASSETS_MAGIC, ASSETS_LIMIT),
        }
    }

    fn validate(&self) -> Result<()> {
        let Self::Assets(manifest) = self else {
            return Ok(());
        };
        ensure!(
            manifest.version == 2,
            "unsupported release manifest version"
        );
        let mut paths = BTreeSet::new();
        for asset in &manifest.entries {
            let path = asset.path.to_ascii_lowercase();
            ensure!(
                path.split('/').all(valid_component)
                    && !matches!(path.split('/').next(), Some("build-id" | "manifest.json")),
                "invalid release asset path {}",
                asset.path
            );
            ensure!(paths.insert(path), "duplicate release asset {}", asset.path);
        }
        for path in &paths {
            for (index, _) in path.match_indices('/') {
                ensure!(
                    !paths.contains(&path[..index]),
                    "release asset is used as a directory: {path}"
                );
            }
        }
        for required in BINARIES {
            ensure!(
                paths.contains(&required.to_ascii_lowercase()),
                "missing {required}"
            );
        }
        Ok(())
    }

    pub(super) fn verify(&self, dir: &Path) -> Result<()> {
        self.validate()?;
        for (name, entry) in self.entries() {
            let mut f = open_asset(dir, name)?;
            ensure!(
                f.metadata()?.len() == entry.bytes && hash(&mut f)? == entry.sha256,
                "checksum mismatch for {name}"
            );
        }
        Ok(())
    }
}

fn valid_component(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with('.')
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return false;
    }
    let stem = name.split('.').next().unwrap_or_default();
    !matches!(stem, "con" | "prn" | "aux" | "nul")
        && !(stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.as_bytes()[3].is_ascii_digit())
}

fn open_asset(dir: &Path, name: &str) -> Result<File> {
    let mut components = name.split('/').peekable();
    let mut path = dir.to_path_buf();
    while let Some(component) = components.next() {
        path.push(component);
        let metadata = fs::symlink_metadata(&path)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            ensure!(
                metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                "invalid release asset {name}"
            );
        }
        ensure!(
            if components.peek().is_some() {
                metadata.is_dir()
            } else {
                metadata.is_file()
            },
            "invalid release asset {name}"
        );
    }
    Ok(File::open(path)?)
}

pub(super) fn path_in(root: &Path, name: &str) -> PathBuf {
    let mut path = root.to_path_buf();
    // Extended-length Windows paths require native separators even though
    // the manifest always records relative paths with forward slashes.
    path.extend(name.split('/'));
    path
}

pub(super) fn bundle(stub: &Path, dir: &Path, setup: &Path, signed: bool) -> Result<()> {
    bundle_with_assets(stub, dir, setup, signed, &[])
}

pub(super) fn bundle_with_assets(
    stub: &Path,
    dir: &Path,
    setup: &Path,
    signed: bool,
    assets: &[String],
) -> Result<()> {
    let mut output = File::create_new(setup)?;
    io::copy(&mut File::open(stub)?, &mut output)?;
    let mut entries = Vec::with_capacity(BINARIES.len() + assets.len());
    for name in BINARIES
        .into_iter()
        .chain(assets.iter().map(String::as_str))
    {
        let mut source = open_asset(dir, name)?;
        let sha256 = hash(&mut source)?;
        source.rewind()?;
        let bytes = io::copy(&mut source, &mut output)?;
        entries.push(Entry { bytes, sha256 });
    }
    let manifest = if assets.is_empty() {
        Manifest::Legacy(LegacyManifest {
            signed,
            entries: entries
                .try_into()
                .map_err(|_| anyhow::anyhow!("missing payload"))?,
        })
    } else {
        Manifest::Assets(AssetManifest {
            version: 2,
            signed,
            entries: BINARIES
                .into_iter()
                .chain(assets.iter().map(String::as_str))
                .zip(entries)
                .map(|(path, entry)| Asset {
                    path: path.to_owned(),
                    entry,
                })
                .collect(),
        })
    };
    manifest.validate()?;
    let bytes = serde_json::to_vec(&manifest)?;
    let (magic, limit) = manifest.format();
    ensure!(
        bytes.len() as u64 <= limit,
        "installer manifest is too large"
    );
    output.write_all(&bytes)?;
    output.write_all(&(bytes.len() as u64).to_le_bytes())?;
    output.write_all(magic)?;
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
        let magic = at::<16>(f, footer + 8)?;
        let limit = match &magic {
            LEGACY_MAGIC => LEGACY_LIMIT,
            ASSETS_MAGIC => ASSETS_LIMIT,
            _ => continue,
        };
        let size = u64::from_le_bytes(at(f, footer)?);
        ensure!(
            size <= limit && size <= footer,
            "invalid installer manifest size"
        );
        let manifest_at = footer - size;
        f.seek(SeekFrom::Start(manifest_at))?;
        let manifest: Manifest = serde_json::from_reader(f.take(size))?;
        ensure!(
            manifest.format().0 == &magic,
            "installer manifest format mismatch"
        );
        manifest.validate()?;
        let start = manifest
            .entries()
            .try_fold(manifest_at, |start, (_, entry)| {
                start
                    .checked_sub(entry.bytes)
                    .context("invalid payload length")
            })?;
        return Ok(Some((start, manifest)));
    }
    Ok(None)
}

pub(super) fn extract(f: &mut File, start: u64, manifest: &Manifest, dir: &Path) -> Result<()> {
    manifest.validate()?;
    f.seek(SeekFrom::Start(start))?;
    for (name, entry) in manifest.entries() {
        let path = path_in(dir, name);
        fs::create_dir_all(path.parent().context("release asset needs a parent")?)?;
        let mut output = File::create_new(path)?;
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
            assert_eq!(stored.signed(), signed);
            let legacy = fs::read(destination.path().join("manifest.json"))?;
            assert_eq!(stored.id()?, hex::encode(Sha256::digest(legacy)));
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

    #[test]
    fn versioned_archive_restores_nested_assets_under_a_canonical_windows_path() -> Result<()> {
        let source = tempfile::tempdir()?;
        let stub = stub(source.path())?;
        for name in BINARIES {
            fs::write(source.path().join(name), name)?;
        }
        let resource = "en-us/resources.pri";
        fs::create_dir(source.path().join("en-us"))?;
        fs::write(path_in(source.path(), resource), "resource")?;
        let destination = tempfile::tempdir()?;
        let destination = destination.path().canonicalize()?;
        let setup = source.path().join("setup.exe");
        bundle_with_assets(&stub, source.path(), &setup, false, &[resource.to_owned()])?;
        let mut image = File::open(setup)?;
        let (start, manifest) = inspect(&mut image)?.context("missing manifest")?;
        assert_eq!(manifest.format().0, ASSETS_MAGIC);
        extract(&mut image, start, &manifest, &destination)?;
        let stored = Manifest::read(&destination)?;
        assert_eq!(stored.id()?, manifest.id()?);
        assert_eq!(
            fs::read_to_string(path_in(&destination, resource))?,
            "resource"
        );
        fs::write(path_in(&destination, resource), "changed!")?;
        assert!(stored.verify(&destination).is_err());
        Ok(())
    }

    #[test]
    fn versioned_manifest_rejects_traversal_reserved_names_and_aliases() {
        let manifest = |paths: &[&str]| {
            Manifest::Assets(AssetManifest {
                version: 2,
                signed: false,
                entries: BINARIES
                    .into_iter()
                    .chain(paths.iter().copied())
                    .map(|path| Asset {
                        path: path.to_owned(),
                        entry: Entry {
                            bytes: 0,
                            sha256: String::new(),
                        },
                    })
                    .collect(),
            })
        };
        assert!(manifest(&["en-US/resources.pri"]).validate().is_ok());
        for invalid in [
            &["en-US/../escape"][..],
            &["C:/escape"],
            &["/absolute"],
            &["en-US//resource"],
            &["en-US/resource:stream"],
            &["en-US/COM1.dll"],
            &["en-US/alias."],
            &["manifest.json/x"],
            &["agentchat.exe"],
            &["readme", "README/child"],
        ] {
            assert!(manifest(invalid).validate().is_err(), "{invalid:?}");
        }
    }
}
