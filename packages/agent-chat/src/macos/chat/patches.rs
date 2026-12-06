use agent_chat_protocol::FilePatch;

// Only split on unprefixed Git file headers, never a matching line of hunk content.
// Keep each file's original bytes (including the last newline) for selection/copy.
pub(super) fn split(patch: &str) -> Vec<FilePatch> {
    if patch.is_empty() {
        return Vec::new();
    }
    let mut sections: Vec<String> = vec![];
    for line in patch.split_inclusive('\n') {
        if sections.is_empty() || line.starts_with("diff --git ") {
            sections.push(String::new());
        }
        if let Some(section) = sections.last_mut() {
            section.push_str(line);
        }
    }
    sections
        .into_iter()
        .map(|text| {
            let lines = text.lines().take_while(|s| !s.starts_with("@@"));
            let mut name = None;
            for prefix in [
                "rename to ",
                "copy to ",
                "+++ ",
                "--- ",
                "rename from ",
                "copy from ",
            ] {
                if let Some(path) = lines
                    .clone()
                    .find_map(|s| s.strip_prefix(prefix))
                    .map(|p| p.split('\t').next().unwrap_or(p))
                    .filter(|p| *p != "/dev/null")
                {
                    let path = path.trim_matches('"');
                    name = Some(match prefix {
                        "+++ " => path.strip_prefix("b/").unwrap_or(path),
                        "--- " => path.strip_prefix("a/").unwrap_or(path),
                        _ => path,
                    });
                    break;
                }
            }
            let name = name.or_else(|| {
                text.lines()
                    .next()?
                    .strip_prefix("diff --git ")?
                    .rsplit_once(" b/")
                    .map(|pair| pair.1)
            });
            FilePatch {
                path: name.unwrap_or("Unified patch").to_owned(),
                patch: text,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn preserves_file_content_and_handles_renames_and_deletions() {
        let text = "diff --git a/a b/a\n--- a/a\n+++ /dev/null\n@@ -1 +0 @@\n-old\ndiff --git a/b b/new name\nrename from b\nrename to new name\n";
        let files = super::split(text);
        assert_eq!(
            files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["a", "new name"]
        );
        assert_eq!(
            files.iter().map(|f| f.patch.as_str()).collect::<String>(),
            text
        );
        assert!(super::split("").is_empty());
    }
}
