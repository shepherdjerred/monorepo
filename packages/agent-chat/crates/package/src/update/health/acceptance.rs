use super::*;
use crate::update::{self, DevProfile, Options, Paths, Profile, gui};
use serde_json::{Value, json};

fn run_update(root: &Path, bundle: &Path, id: &str) -> Result<()> {
    update::install(Options {
        profile: Profile {
            profile_root: Some(root.to_owned()),
            launch: false,
        },
        build_id: Some(id.to_owned()),
        bundle: Some(bundle.to_owned()),
        sign: None,
        providers: Some(root.join("providers.json")),
        project: vec![root.join("project")],
    })
}

#[test]
#[ignore = "packaged macOS LaunchAgent acceptance; requires a logged-in GUI domain"]
fn failed_release_restores_the_original_worker_and_incompatible_release_never_restarts_it()
-> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().canonicalize()?;
    let source = if let Some(bundle) = std::env::var_os("AGENT_CHAT_UPDATE_TEST_BUNDLE") {
        bundle.into()
    } else {
        let out = root.join("package");
        crate::package_bundle(&crate::Package {
            out: out.clone(),
            sign: None,
        })?;
        out.join(gui::NAME)
    };
    fs::create_dir(root.join("project"))?;
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../host/tests/fixtures/acp.rs");
    let provider = root.join("fixture");
    crate::run(
        Command::new("rustc")
            .arg("--edition=2024")
            .arg(fixture)
            .arg("-o")
            .arg(&provider),
    )?;
    fs::write(
        root.join("providers.json"),
        serde_json::to_vec(
            &json!([{"id":"fixture","name":"Fixture","command":provider,"args":[]}]),
        )?,
    )?;
    let paths = Paths::new(Some(&root))?;
    let exercise = (|| -> Result<()> {
        run_update(&root, &source, "acceptance-healthy")?;
        let host = Host::connect(&paths.host)?;
        let get = |path: &str| {
            host.http
                .get(host.endpoint.join(path)?)
                .bearer_auth(&host.token)
                .send()?
                .error_for_status()?
                .json::<Value>()
                .map_err(anyhow::Error::from)
        };
        let info = get("/v1/hosts/current")?;
        let project = info["projects"][0]["id"]
            .as_str()
            .context("fixture project is unavailable")?;
        let chat:Value=host.http.post(host.endpoint.join("/v1/chats")?).bearer_auth(&host.token).json(&json!({
            "command_id":"fixture-create","project_id":project,"provider_id":"fixture","title":"Rollback fixture","workspace":"existing"
        })).send()?.error_for_status()?.json()?;
        let id = chat["id"].as_str().context("missing fixture chat")?;
        host.http
            .post(host.endpoint.join(&format!("/v1/chats/{id}/prepare"))?)
            .bearer_auth(&host.token)
            .send()?
            .error_for_status()?;
        let started = Instant::now();
        let original = loop {
            let live = host.runtime()?.context("missing runtime")?;
            if live.workers.len() == 1 {
                break live;
            }
            ensure!(
                started.elapsed() < Duration::from_secs(15),
                "worker did not start"
            );
            std::thread::sleep(Duration::from_millis(50));
        };
        let broken = root.join("broken.app");
        gui::copy(&source, &broken)?;
        let binary = broken.join("Contents/MacOS/agent-chat-host");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/candidate.rs");
        fs::remove_file(&binary)?;
        crate::run(
            Command::new("rustc")
                .arg("--edition=2024")
                .arg(fixture)
                .arg("-o")
                .arg(&binary),
        )?;
        crate::sign(&binary, None)?;
        crate::sign(&broken, None)?;
        let before = fs::read(paths.host.join("connection.json"))?;
        let rejected = run_update(&root, &broken, "acceptance-incompatible")
            .expect_err("incompatible release was accepted");
        ensure!(
            rejected.to_string().contains("schema"),
            "wrong rejection: {rejected:#}"
        );
        assert!(
            before == fs::read(paths.host.join("connection.json"))?,
            "coordinator rotated during preflight refusal"
        );
        assert_eq!(
            host.runtime()?.context("runtime disappeared")?.workers,
            original.workers
        );
        let failed = run_update(&root, &broken, "acceptance-crashed")
            .expect_err("failing release was accepted");
        ensure!(
            !failed.to_string().contains("rollback failed"),
            "{failed:#}"
        );
        let restored = wait(&paths.host, &original.build_id, &original.workers)?;
        assert_eq!(restored.workers, original.workers);
        assert_eq!(
            paths.link("current")?.as_deref(),
            Some("acceptance-healthy")
        );
        run_update(&root, &source, "acceptance-next")?;
        update::rollback(Profile {
            profile_root: Some(root.clone()),
            launch: false,
        })?;
        assert_eq!(
            wait(&paths.host, &original.build_id, &original.workers)?.workers,
            original.workers
        );
        // The updater dies after switching the pointer, before launchd is
        // asked to respawn. Its next invocation recovers the proven release.
        let host = Host::connect(&paths.host)?;
        let before = fs::read(paths.host.join("connection.json"))?;
        let drained = host.drain()?;
        update::recovery::Handoff::record(
            &paths,
            "acceptance-healthy",
            "acceptance-next",
            &fs::read_to_string(&paths.plist)?,
            &drained.workers,
        )?;
        paths.point("current", "acceptance-next")?;
        run_update(&root, &source, "acceptance-healthy")?;
        ensure!(
            fs::read(paths.host.join("connection.json"))? == before,
            "pre-respawn recovery unnecessarily replaced the serving coordinator"
        );
        assert_eq!(
            host.runtime()?
                .context("runtime missing after journal recovery")?
                .workers,
            original.workers
        );
        Ok(())
    })();
    let cleanup = update::stop(DevProfile {
        profile_root: root,
        coordinator_only: false,
        gui_only: false,
    });
    exercise?;
    cleanup
}
