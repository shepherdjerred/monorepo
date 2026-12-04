use super::*;
use crate::windows::{self, DevProfile, Handoff, Layout, archive, optional, write_json};
use serde_json::{Value, json};
use std::path::PathBuf;

#[test]
#[ignore = "requires a real signed Windows release"]
fn signed_setup_and_all_payloads_verify_and_a_modified_image_is_rejected() -> Result<()> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let setup = PathBuf::from(
        std::env::var_os("AGENT_CHAT_SIGNED_BUNDLE")
            .context("set AGENT_CHAT_SIGNED_BUNDLE to the signed installer")?,
    );
    let verify = windows::integration::verify_signature;
    verify(&setup)?;
    let dir = tempfile::tempdir()?;
    let mut file = fs::File::open(&setup)?;
    let (offset, manifest) =
        archive::inspect(&mut file)?.context("installer is missing its manifest")?;
    ensure!(manifest.signed(), "expected a signed build");
    archive::extract(&mut file, offset, &manifest, dir.path())?;
    for name in archive::BINARIES {
        verify(&dir.path().join(name))?;
    }
    let modified = dir.path().join(archive::BINARIES[3]);
    let mut image = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&modified)?;
    // A DOS-stub byte is covered by Authenticode but unnecessary for parsing
    // the PE or locating the embedded certificate.
    image.seek(SeekFrom::Start(65))?;
    let mut byte = [0u8; 1];
    image.read_exact(&mut byte)?;
    byte[0] ^= 1;
    image.seek(SeekFrom::Start(65))?;
    image.write_all(&byte)?;
    drop(image);
    let rejection =
        verify(&modified).expect_err("a modified executable passed signature verification");
    ensure!(
        rejection.to_string().contains("agent-chatctl.exe")
            && rejection.to_string().contains("Status="),
        "{rejection:#}"
    );
    let absent = verify(&dir.path().join("absent.exe")).expect_err("invalid target passed");
    ensure!(
        absent
            .to_string()
            .contains("cannot open Authenticode verification target"),
        "{absent:#}"
    );
    println!(
        "Verified the signed setup and all five embedded executables; rejected a modified CLI and a missing target."
    );
    Ok(())
}

fn install(exe: &Path, root: &Path, workspace: &Path, config: &Path, build: &str) -> Result<()> {
    let result = Command::new(exe)
        .arg("--profile-root")
        .arg(root)
        .arg("--build-id")
        .arg(build)
        .arg("--project")
        .arg(workspace)
        .arg("--providers")
        .arg(config)
        .output()?;
    ensure!(
        result.status.success(),
        "installer failed: {}",
        String::from_utf8_lossy(&result.stderr).trim()
    );
    Ok(())
}
fn compile(source: &Path, exe: &Path) -> Result<()> {
    crate::run(
        Command::new("rustc")
            .arg("--edition=2024")
            .arg(source)
            .arg("-o")
            .arg(exe),
    )
}
fn prepare_chat(layout: &Layout) -> Result<Runtime> {
    let host = Host::connect(&layout.host())?;
    let info: Value = host
        .http
        .get(host.endpoint.join("v1/hosts/current")?)
        .bearer_auth(&host.token)
        .send()?
        .error_for_status()?
        .json()?;
    let project = info["projects"][0]["id"]
        .as_str()
        .context("missing project")?;
    let chat:Value = host.http.post(host.endpoint.join("v1/chats")?).bearer_auth(&host.token).json(&json!({
        "command_id":"windows-rollback-chat","project_id":project,"provider_id":"fixture","title":"Rollback fixture","workspace":"existing"
    })).send()?.error_for_status()?.json()?;
    let id = chat["id"].as_str().context("missing chat")?;
    host.http
        .post(host.endpoint.join(&format!("v1/chats/{id}/prepare"))?)
        .bearer_auth(&host.token)
        .send()?
        .error_for_status()?;
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        let runtime = host.runtime()?.context("no runtime")?;
        if runtime.workers.len() == 1 {
            return Ok(runtime);
        }
        ensure!(Instant::now() < deadline, "fixture worker did not start");
        std::thread::sleep(Duration::from_millis(100));
    }
}
#[test]
#[ignore = "runs the packaged Windows installer and per-user scheduler in an isolated interactive profile"]
fn windows_failed_update_restores_original_worker_and_explicit_rollback() -> Result<()> {
    let setup = PathBuf::from(
        std::env::var_os("AGENT_CHAT_TEST_BUNDLE")
            .context("set AGENT_CHAT_TEST_BUNDLE to the unsigned QA installer")?,
    );
    let legacy_setup = std::env::var_os("AGENT_CHAT_TEST_LEGACY_BUNDLE").map(PathBuf::from);
    if let Some(legacy) = &legacy_setup {
        let (_, original) = archive::inspect(&mut fs::File::open(legacy)?)?
            .context("legacy setup is missing its manifest")?;
        let (_, candidate) = archive::inspect(&mut fs::File::open(&setup)?)?
            .context("WinUI setup is missing its manifest")?;
        ensure!(
            matches!(original, archive::Manifest::Legacy(_)),
            "expected a v1 legacy setup"
        );
        ensure!(
            matches!(candidate, archive::Manifest::Assets(_)),
            "expected a v2 WinUI setup"
        );
    }
    let stub = PathBuf::from(
        std::env::var_os("AGENT_CHAT_TEST_PACKAGE")
            .context("set AGENT_CHAT_TEST_PACKAGE to its standalone packager")?,
    );
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("profile");
    let project = temp.path().join("test project");
    fs::create_dir(&project)?;
    let source = Path::new(env!("CARGO_MANIFEST_DIR"));
    let provider = temp.path().join("fixture.exe");
    compile(&source.join("../host/tests/fixtures/acp.rs"), &provider)?;
    let config = temp.path().join("providers.json");
    fs::write(
        &config,
        serde_json::to_vec(
            &json!([{"id":"fixture","name":"Fixture","command":provider,"args":[]}]),
        )?,
    )?;
    let binaries = tempfile::tempdir_in(temp.path())?;
    let host_exe = binaries.path().join(archive::BINARIES[1]);
    compile(&source.join("tests/fixtures/candidate.rs"), &host_exe)?;
    for name in archive::BINARIES {
        if name != archive::BINARIES[1] {
            fs::copy(&host_exe, binaries.path().join(name))?;
        }
    }
    let broken = temp.path().join("broken-setup.exe");
    archive::bundle(&stub, binaries.path(), &broken, false)?;
    // A first install with an unstartable candidate releases ownership so a
    // corrected setup can run normally against the same profile.
    install(&broken, &root, &project, &config, "initial-crash")
        .expect_err("unstartable first release succeeded");
    ensure!(
        root.join("candidate-attempt-initial-crash").is_file(),
        "the failing coordinator was never launched"
    );
    ensure!(
        !root.join("runtime/handoff.json").exists(),
        "failed first installation blocked recovery"
    );
    install(
        legacy_setup.as_deref().unwrap_or(&setup),
        &root,
        &project,
        &config,
        "proven",
    )?;
    let layout = Layout::open(Some(&root))?;
    let exercise = (|| -> Result<()> {
        let original = prepare_chat(&layout)?;
        let before = fs::read(layout.host().join("connection.json"))?;
        let failure = install(&broken, &root, &project, &config, "qa-incompatible")
            .expect_err("incompatible schema was accepted");
        ensure!(failure.to_string().contains("schema"), "{failure:#}");
        ensure!(
            before == fs::read(layout.host().join("connection.json"))?,
            "preflight restarted the healthy coordinator"
        );
        let failed = install(&broken, &root, &project, &config, "qa-crash")
            .expect_err("crashing replacement accepted");
        ensure!(
            root.join("candidate-attempt-qa-crash").is_file(),
            "candidate did not reach its startup failure"
        );
        ensure!(
            !failed
                .to_string()
                .contains("restoring previous release also failed"),
            "{failed:#}"
        );
        assert_eq!(
            wait(&layout.host(), "proven", &original.workers)?.workers,
            original.workers
        );
        let old = layout.installed()?.context("no restored installation")?;
        assert_eq!(old.current, "proven");
        ensure!(
            !layout.runtime.join("handoff.json").exists(),
            "rollback journal was left behind"
        );
        install(&setup, &root, &project, &config, "next")?;
        assert_eq!(
            wait(&layout.host(), "next", &original.workers)?.workers,
            original.workers
        );
        windows::rollback(&windows::Profile {
            profile_root: Some(root.clone()),
            launch: false,
        })?;
        assert_eq!(
            wait(&layout.host(), "proven", &original.workers)?.workers,
            original.workers
        );
        let old = layout.installed()?.context("no restored installation")?;
        let mut next = old.clone();
        next.current = "next".into();
        let before = fs::read(layout.host().join("connection.json"))?;
        let workers = Host::connect(&layout.host())?.drain()?.workers;
        write_json(
            &layout.runtime.join("handoff.json"),
            &Handoff {
                before: Some(old),
                next,
                workers,
                open: false,
            },
        )?;
        windows::recover(&layout)?;
        ensure!(
            before == fs::read(layout.host().join("connection.json"))?,
            "recovery restarted the still-serving original"
        );
        assert_eq!(
            wait(&layout.host(), "proven", &original.workers)?.workers,
            original.workers
        );
        assert!(optional::<Handoff>(&layout.runtime.join("handoff.json"))?.is_none());
        println!(
            "Original worker PID {} survived refused compatibility, failed health, successful update, rollback, and journal recovery.",
            original.workers[0].pid
        );
        Ok(())
    })();
    let cleanup = windows::stop(&DevProfile {
        profile_root: root,
        coordinator_only: false,
        gui_only: false,
    });
    exercise?;
    cleanup
}
