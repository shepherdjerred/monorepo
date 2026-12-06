use anyhow::{Context, Result, ensure};
use std::{fs, os::windows::fs::MetadataExt, path::Path};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

/// Carry the deployment layout emitted by windows-reactor-setup. Its private
/// runtime lives beside the app, including localization and XAML subdirectories.
pub(super) fn stage(source: &Path, destination: &Path) -> Result<Vec<String>> {
    for required in ["Microsoft.WindowsAppRuntime.dll", "Microsoft.UI.Xaml.dll"] {
        ensure!(
            source.join(required).is_file(),
            "missing staged WinUI runtime file {required}"
        );
    }
    let mut entries = Vec::new();
    for child in fs::read_dir(source)? {
        let child = child?;
        let name = child
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("non-Unicode Cargo output name"))?;
        let metadata = fs::symlink_metadata(child.path())?;
        if metadata.is_dir() {
            if matches!(
                name.as_str(),
                ".fingerprint" | "build" | "deps" | "examples" | "incremental"
            ) {
                continue;
            }
        } else if !Path::new(&name)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("dll") || ext.eq_ignore_ascii_case("pri"))
        {
            continue;
        }
        stage_entry(&child.path(), destination, &name, &mut entries)?;
    }
    entries.sort_unstable();
    Ok(entries)
}

fn stage_entry(
    source: &Path,
    destination: &Path,
    name: &str,
    entries: &mut Vec<String>,
) -> Result<()> {
    let metadata = fs::symlink_metadata(source)?;
    ensure!(
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "runtime asset is a reparse point: {name}"
    );
    if metadata.is_dir() {
        for child in fs::read_dir(source)? {
            let child = child?;
            let basename = child.file_name();
            let basename = basename
                .to_str()
                .context("non-Unicode runtime asset name")?;
            stage_entry(
                &child.path(),
                destination,
                &format!("{name}/{basename}"),
                entries,
            )?;
        }
    } else {
        ensure!(
            metadata.is_file(),
            "runtime asset is not a regular file: {name}"
        );
        let target = super::archive::path_in(destination, name);
        fs::create_dir_all(target.parent().context("runtime asset needs a parent")?)?;
        fs::copy(source, target)?;
        entries.push(name.to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_runtime_layout_and_skips_cargo_outputs() -> Result<()> {
        let build = tempfile::tempdir()?;
        let output = tempfile::tempdir()?;
        for name in ["deps", "en-us", "Microsoft.UI.Xaml/resources"] {
            fs::create_dir_all(build.path().join(name))?;
        }
        for name in [
            "Microsoft.UI.Xaml.dll",
            "Microsoft.WindowsAppRuntime.dll",
            "en-us/resources.pri",
            "Microsoft.UI.Xaml/resources/theme.xbf",
            "agent-chat.exe",
            "agent-chat.pdb",
            ".windows-reactor-setup.lock",
            "deps/unrelated.dll",
        ] {
            fs::write(build.path().join(name), name)?;
        }
        assert_eq!(
            stage(build.path(), output.path())?,
            [
                "Microsoft.UI.Xaml.dll",
                "Microsoft.UI.Xaml/resources/theme.xbf",
                "Microsoft.WindowsAppRuntime.dll",
                "en-us/resources.pri",
            ]
        );
        assert!(!output.path().join("deps").exists());
        assert!(!output.path().join("agent-chat.exe").exists());
        assert_eq!(
            fs::read_to_string(output.path().join("en-us/resources.pri"))?,
            "en-us/resources.pri"
        );
        Ok(())
    }
}
