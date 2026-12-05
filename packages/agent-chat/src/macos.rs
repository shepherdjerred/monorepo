//! The Mac app owns its AppKit application, windows, menus, and native child views.

#[path = "macos/chat.rs"]
#[cfg_attr(
    test,
    expect(
        dead_code,
        reason = "the standalone chat fixture includes this module directly and uses its popover accessors"
    )
)]
mod chat;
#[path = "macos/controls.rs"]
#[expect(
    unsafe_code,
    reason = "Objective-C target/action bridge retained by the native control"
)]
mod controls;
#[path = "macos/forms.rs"]
mod forms;
#[path = "macos/inbox.rs"]
#[expect(unsafe_code, reason = "typed AppKit table delegate and data source")]
mod inbox;
#[path = "macos/menu.rs"]
#[expect(
    unsafe_code,
    reason = "Objective-C application and toolbar delegate with typed menu actions"
)]
mod menu;
#[path = "macos/placement.rs"]
mod placement;
#[path = "macos/preview.rs"]
mod preview;
#[path = "macos/shell.rs"]
mod shell;
#[path = "macos/sidebar.rs"]
#[expect(
    unsafe_code,
    reason = "Objective-C NSTableView data source and selection delegate"
)]
mod sidebar;

#[cfg(test)]
#[path = "../tests/native_restore/window.rs"]
pub mod restore_test;
#[cfg(test)]
#[path = "macos/smoke.rs"]
pub mod smoke;

use agent_chat_client::Intent;
use dispatch2::DispatchQueue;
use objc2::{MainThreadMarker, rc::Retained, runtime::ProtocolObject};
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use shell::Shell;
use std::{cell::OnceCell, process::ExitCode, sync::mpsc::Sender};

thread_local! {static WINDOW: OnceCell<Shell> = const { OnceCell::new() };}

fn with_shell(f: impl FnOnce(&Shell)) {
    WINDOW.with(|slot| {
        if let Some(shell) = slot.get() {
            f(shell);
        }
    });
}

fn install(
    mtm: MainThreadMarker,
    app: &NSApplication,
    tx: Sender<Intent>,
    profile: Option<agent_chat_client::ClientProfile>,
) -> Retained<menu::Delegate> {
    let delegate = menu::Delegate::new(mtm);
    let shell = Shell::new(mtm, &delegate, tx, profile);
    WINDOW.with(|slot| {
        assert!(
            slot.set(shell).is_ok(),
            "a single application window is installed"
        )
    });
    app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    menu::install(mtm, app, &delegate);
    delegate
}

pub(super) fn run() -> ExitCode {
    let Some(mtm) = MainThreadMarker::new() else {
        return ExitCode::FAILURE;
    };
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    let profile = match profile() {
        Ok(p) => p,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    let (tx, rx) = agent_chat_client::start_with_profile(profile.clone());
    let _delegate = install(mtm, &app, tx, Some(profile));
    // Deliver events in worker order, without a polling timer. Only the main
    // queue ever touches an AppKit object or the window's client state.
    std::thread::spawn(move || {
        for update in rx {
            DispatchQueue::main().exec_async(move || with_shell(|s| s.apply(update)));
        }
    });
    app.run();
    ExitCode::SUCCESS
}
fn profile() -> Result<agent_chat_client::ClientProfile, String> {
    let bundle = objc2_foundation::NSBundle::mainBundle();
    if let Some(raw) = bundle.objectForInfoDictionaryKey(&objc2_foundation::NSString::from_str(
        "AgentChatProfileRoot",
    )) {
        let path = raw
            .downcast::<objc2_foundation::NSString>()
            .map_err(|_| "AgentChatProfileRoot must be a path.")?;
        agent_chat_client::ClientProfile::isolated(std::path::Path::new(&path.to_string()))
    } else {
        agent_chat_client::ClientProfile::production()
    }
}
