//! Complete paths in the selected chat's checkout, including on a paired host.
use super::*;
use std::{collections::BTreeSet, fs, io::ErrorKind, path::Path as FsPath};

#[derive(Deserialize)]
pub(super) struct Prefix {
    #[serde(default)]
    prefix: String,
}

pub(super) async fn list(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Query(query): Query<Prefix>,
) -> Api<Vec<String>> {
    let root = host.store.directory(&ChatId(id))?.directory;
    tokio::task::spawn_blocking(move || complete(&root, &query.prefix).map(Json))
        .await
        .map_err(anyhow::Error::from)?
}

fn complete(root: &FsPath, prefix: &str) -> Result<Vec<String>, HostError> {
    if prefix.len() > 4096
        || prefix.starts_with('/')
        || prefix.contains(['\\', ':'])
        || prefix.chars().any(char::is_control)
        || prefix
            .split('/')
            .any(|component| matches!(component, "." | ".." | ".git"))
    {
        return Err(HostError::invalid("Enter a relative workspace path."));
    }
    let (parent, fragment) = prefix.rsplit_once('/').unwrap_or(("", prefix));
    let root = root
        .canonicalize()
        .map_err(|_| HostError::unavailable("Workspace is unavailable."))?;
    let directory = match root.join(parent).canonicalize() {
        Ok(path) if path.starts_with(&root) => path,
        Ok(_) => return Err(HostError::invalid("Folder is outside the chat workspace.")),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(HostError::unavailable("Cannot access workspace folder.")),
    };
    let listing = fs::read_dir(directory)
        .map_err(|_| HostError::unavailable("Cannot list workspace folder."))?;
    let mut results = BTreeSet::new();
    let needle = fragment.to_lowercase();
    for entry in listing {
        let entry = entry.map_err(anyhow::Error::from)?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name == ".git"
            || (name.starts_with('.') && !needle.starts_with('.'))
            || !name.to_lowercase().starts_with(&needle)
        {
            continue;
        }
        let kind = entry.file_type().map_err(anyhow::Error::from)?;
        if !kind.is_dir() && !kind.is_file() {
            continue;
        }
        let suffix = if kind.is_dir() { "/" } else { "" };
        let path = if parent.is_empty() {
            format!("{name}{suffix}")
        } else {
            format!("{parent}/{name}{suffix}")
        };
        results.insert(path);
        if results.len() > 64 {
            results.pop_last();
        }
    }
    Ok(results.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completes_only_the_selected_checkout_component() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        fs::create_dir(root.path().join("src"))?;
        fs::write(root.path().join("src/main.rs"), "")?;
        fs::write(root.path().join(".hidden"), "")?;
        assert_eq!(complete(root.path(), "")?, ["src/"]);
        assert_eq!(complete(root.path(), "src/MA")?, ["src/main.rs"]);
        assert!(complete(root.path(), "src/../../").is_err());
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir()?;
            std::os::unix::fs::symlink(outside.path(), root.path().join("external"))?;
            assert!(complete(root.path(), "external/").is_err());
        }
        Ok(())
    }
}
