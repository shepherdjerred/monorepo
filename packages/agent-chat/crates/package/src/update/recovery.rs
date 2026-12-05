//! Durable handoff between a healthy installed release and its replacement.
//! launchd and the workers are independent of the updater's own process.
use super::{
    Paths, Service, atomic_write, gui,
    health::{self, Host, Worker},
    legacy, valid_id, verify_release,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Deserialize, Serialize)]
pub(super) struct Handoff {
    original: String,
    candidate: String,
    earlier: Option<String>,
    plist: String,
    config: Vec<u8>,
    workers: Vec<Worker>,
    gui_was_open: bool,
}
impl Handoff {
    pub(super) fn record(
        paths: &Paths,
        old: &str,
        new: &str,
        plist: &str,
        workers: &[Worker],
    ) -> Result<()> {
        let handoff = Self {
            original: old.into(),
            candidate: new.into(),
            earlier: paths.link("previous")?,
            plist: plist.into(),
            config: fs::read(paths.runtime.join("service.json"))?,
            workers: workers.to_owned(),
            gui_was_open: gui::running(&paths.app),
        };
        atomic_write(
            &paths.runtime.join("handoff.json"),
            &serde_json::to_vec(&handoff)?,
        )
    }
    pub(super) fn clear(paths: &Paths) -> Result<()> {
        let file = paths.runtime.join("handoff.json");
        match fs::remove_file(file) {
            Ok(()) => fs::File::open(&paths.runtime)?.sync_all()?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        Ok(())
    }
    pub(super) fn recover(paths: &Paths) -> Result<()> {
        let bytes = match fs::read(paths.runtime.join("handoff.json")) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let handoff: Self = serde_json::from_slice(&bytes)?;
        ensure!(
            valid_id(&handoff.original) && valid_id(&handoff.candidate),
            "invalid interrupted update record"
        );
        let current = paths
            .link("current")?
            .context("interrupted update has no selected release")?;
        ensure!(
            current == handoff.original || current == handoff.candidate,
            "installed release changed independently of the interrupted update"
        );
        let old = paths.release(&handoff.original);
        let compat = verify_release(&old, &handoff.original)?;
        let service = Service::new(paths)?;
        let held = legacy::held(&paths.host)?;
        let mut expected = health::pinned(paths, &compat, !held, service.domain())?;
        let mut original_serving = false;
        let mut host = None;
        if held {
            ensure!(
                service.loaded()?,
                "unmanaged coordinator owns an interrupted update"
            );
            let serving = Host::connect(&paths.host)?;
            let live = serving
                .runtime()?
                .context("unmanaged coordinator owns an interrupted update")?;
            ensure!(
                live.build_id == handoff.original || live.build_id == handoff.candidate,
                "coordinator changed independently of interrupted update"
            );
            compat.accepts(&live)?;
            original_serving = live.build_id == handoff.original
                && fs::read_to_string(&paths.plist)? == handoff.plist;
            if original_serving {
                expected = live.workers;
            } else {
                let drained = serving.drain()?;
                if let Err(e) = compat.accepts(&drained) {
                    serving.resume()?;
                    return Err(e);
                }
                expected = drained.workers;
            }
            host = Some(serving);
        }
        if !handoff
            .workers
            .iter()
            .all(|worker| expected.contains(worker))
        {
            if let Some(serving) = &host {
                serving.resume()?;
            }
            anyhow::bail!(
                "a recorded worker changed since the interrupted update; its current process was preserved"
            );
        }
        paths.point("current", &handoff.original)?;
        if original_serving {
            host.context("original serving host disappeared")?
                .resume()?;
        } else {
            service.start(&handoff.plist)?;
        }
        health::wait(&paths.host, &handoff.original, &expected)?;
        let old_gui = old.join(gui::NAME);
        if !paths.app.try_exists()? || super::signature(&paths.app)? != super::signature(&old_gui)?
        {
            let staging =
                tempfile::tempdir_in(paths.app.parent().context("missing GUI directory")?)?;
            let copy = staging.path().join(gui::NAME);
            gui::copy(&old_gui, &copy)?;
            gui::verify(&copy)?;
            let was_open = gui::close(&paths.app)?;
            gui::exchange(&copy, &paths.app)?;
            if was_open || handoff.gui_was_open {
                gui::open_if_needed(&paths.app)?;
            }
        } else if handoff.gui_was_open {
            gui::open_if_needed(&paths.app)?;
        }
        if let Some(id) = handoff.earlier {
            paths.point("previous", &id)?;
        } else if paths.runtime.join("previous").is_symlink() {
            fs::remove_file(paths.runtime.join("previous"))?;
        }
        atomic_write(&paths.runtime.join("service.json"), &handoff.config)?;
        Self::clear(paths)?;
        println!(
            "Recovered interrupted update to its last verified release {}",
            handoff.original
        );
        Ok(())
    }
}
