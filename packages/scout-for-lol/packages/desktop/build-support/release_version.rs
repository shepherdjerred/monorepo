use std::env;
use std::fs;
use std::path::Path;
use std::process::Command;

fn git_path(arg: &str) -> Option<String> {
    Command::new("git")
        .args(["rev-parse", "--git-path", arg])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

fn watch_git_head() {
    let Some(head_path) = git_path("HEAD") else {
        return;
    };
    println!("cargo:rerun-if-changed={head_path}");
    if let Ok(head_contents) = fs::read_to_string(&head_path)
        && let Some(ref_name) = head_contents.trim().strip_prefix("ref:")
    {
        let ref_name = ref_name.trim();
        if let Some(ref_path) = git_path(ref_name)
            && Path::new(&ref_path).exists()
        {
            println!("cargo:rerun-if-changed={ref_path}");
        }
        if let Some(packed_refs) = git_path("packed-refs")
            && Path::new(&packed_refs).exists()
        {
            println!("cargo:rerun-if-changed={packed_refs}");
        }
    }
}

pub fn emit() {
    println!("cargo:rerun-if-env-changed=SCOUT_DESKTOP_VERSION");
    println!("cargo:rerun-if-env-changed=VERSION");
    let override_version = env::var("SCOUT_DESKTOP_VERSION")
        .ok()
        .or_else(|| env::var("VERSION").ok())
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let release = if let Some(version) = override_version {
        version
    } else {
        watch_git_head();
        let pkg = env!("CARGO_PKG_VERSION");
        let sha = Command::new("git")
            .args(["rev-parse", "--short=10", "HEAD"])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty());
        match sha {
            Some(commit) => format!("{pkg}+git.{commit}"),
            None => pkg.to_owned(),
        }
    };
    println!("cargo:rustc-env=SCOUT_DESKTOP_RELEASE={release}");
}
