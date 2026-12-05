use std::{
    cell::RefCell,
    rc::Rc,
    time::{Duration, Instant},
};

use agent_chat_client::{ClientState, Intent};
use agent_chat_protocol::{HostInfo, ProjectInfo, ProviderInfo, WorkspaceMode};
use objc2::{DowncastTarget, MainThreadMarker, MainThreadOnly, Message, rc::Retained};
use objc2_app_kit::{
    NSAccessibility, NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSButton,
    NSOpenPanel, NSPanel, NSPopUpButton, NSSecureTextField, NSTextField, NSView, NSWindow,
    NSWindowStyleMask,
};
use objc2_foundation::{NSDate, NSPoint, NSRect, NSRunLoop, NSSize, NSString};

use crate::forms;

fn find<T: DowncastTarget>(view: &NSView, predicate: &impl Fn(&T) -> bool) -> Option<Retained<T>> {
    view.retain()
        .downcast()
        .ok()
        .filter(|v| predicate(v))
        .or_else(|| view.subviews().iter().find_map(|v| find(&v, predicate)))
}

fn field<T: DowncastTarget + NSAccessibility>(
    view: &NSView,
    name: &str,
) -> Result<Retained<T>, String> {
    find(view, &|item: &T| {
        item.accessibilityLabel()
            .is_some_and(|s| s.to_string() == name)
    })
    .ok_or_else(|| format!("missing {name} field"))
}

#[expect(
    unsafe_code,
    reason = "performs the native button's installed target/action"
)]
fn click(view: &NSView, title: &str) -> Result<(), String> {
    let button = find(view, &|b: &NSButton| b.title().to_string() == title)
        .ok_or_else(|| format!("missing {title} button"))?;
    // SAFETY: NSButton permits a nil sender and this fixture runs on the main thread.
    unsafe { button.performClick(None) };
    Ok(())
}

fn until(mut predicate: impl FnMut() -> bool) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !predicate() {
        if Instant::now() > deadline {
            return Err("timed out waiting for an AppKit sheet transition".into());
        }
        NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.015));
    }
    Ok(())
}

fn sheet(owner: &NSWindow) -> Result<Retained<NSView>, String> {
    until(|| owner.attachedSheet().is_some())?;
    owner
        .attachedSheet()
        .and_then(|sheet| sheet.contentView())
        .ok_or("missing sheet content".into())
}

fn fixture() -> ClientState {
    let project = |id: &str| ProjectInfo {
        id: id.into(),
        name: "Fixture Project".into(),
    };
    let provider = |id: &str, available| ProviderInfo {
        id: id.into(),
        name: id.into(),
        available,
        models: vec![format!("{id}-model")],
        modes: vec![format!("{id}-mode")],
    };
    ClientState {
        hosts: vec!["Test Host".into()],
        index: Some(0),
        online: true,
        host: Some(HostInfo {
            name: "Test Host".into(),
            scratch_chats: false,
            projects: vec![project("one"), project("two")],
            providers: vec![
                provider("first", true),
                provider("unavailable", false),
                provider("second", true),
            ],
        }),
        ..ClientState::default()
    }
}

#[expect(
    unsafe_code,
    reason = "activate the native popup using its installed action"
)]
fn select_agent(view: &NSView) -> Result<(), String> {
    let agent = field::<NSPopUpButton>(view, "Agent")?;
    assert!(
        !agent
            .itemAtIndex(1)
            .ok_or("missing unavailable provider")?
            .isEnabled()
    );
    agent.selectItemAtIndex(2);
    // SAFETY: this is the selector and target bound together on this same control.
    let delivered = unsafe { agent.sendAction_to(agent.action(), agent.target().as_deref()) };
    assert!(delivered);
    Ok(())
}

pub(super) fn run() -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("AppKit needs the process main thread")?;
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.finishLaunching();
    let owner = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        NSRect::new(NSPoint::new(-4000., -4000.), NSSize::new(760., 580.)),
        NSWindowStyleMask::Titled,
        NSBackingStoreType::Buffered,
        false,
    );
    owner.orderBack(None);
    let mut state = fixture();
    let observed = Rc::new(RefCell::new(Vec::new()));
    let send: Rc<dyn Fn(Intent)> = Rc::new({
        let observed = observed.clone();
        move |i| observed.borrow_mut().push(i)
    });

    state.busy = true;
    forms::new_chat(mtm, &owner, &state, send.clone());
    assert!(owner.attachedSheet().is_none());
    state.busy = false;
    forms::new_chat(mtm, &owner, &state, send.clone());
    let new = sheet(&owner)?;
    forms::hosts(mtm, &owner, &state, send.clone());
    select_agent(&new)?;
    for (name, value) in [
        ("Project", 1),
        ("Model", 1),
        ("Mode", 1),
        ("Working directory", 1),
    ] {
        field::<NSPopUpButton>(&new, name)?.selectItemAtIndex(value);
    }
    field::<NSTextField>(&new, "Chat title")?
        .setStringValue(&NSString::from_str("  A real project  "));
    click(&new, "Start Chat")?;
    click(&new, "Start Chat")?;
    until(|| owner.attachedSheet().is_none())?;
    let Some(Intent::Create(c)) = observed.borrow_mut().pop() else {
        return Err("missing create command".into());
    };
    assert_eq!(
        (
            c.project_id.as_str(),
            c.provider_id.as_str(),
            c.title.as_str()
        ),
        ("two", "second", "A real project")
    );
    assert_eq!(
        (c.model.as_deref(), c.mode.as_deref()),
        (Some("second-model"), Some("second-mode"))
    );
    assert_eq!(c.workspace, WorkspaceMode::Existing);
    assert!(observed.borrow().is_empty());

    forms::hosts(mtm, &owner, &state, send.clone());
    click(&*sheet(&owner)?, "Connect to a Host…")?;
    until(|| {
        owner
            .attachedSheet()
            .is_some_and(|s| s.title().to_string() == "Connect to a Host")
    })?;
    let pair = sheet(&owner)?;
    click(&pair, "Connect")?;
    assert!(observed.borrow().is_empty());
    let fingerprint = "a0".repeat(32);
    field::<NSTextField>(&pair, "Host address")?
        .setStringValue(&NSString::from_str("https://test.invalid:5555"));
    field::<NSTextField>(&pair, "Certificate fingerprint")?
        .setStringValue(&NSString::from_str(&fingerprint));
    field::<NSSecureTextField>(&pair, "Pairing code")?
        .setStringValue(&NSString::from_str("fixture-code"));
    click(&pair, "Connect")?;
    until(|| owner.attachedSheet().is_none())?;
    assert!(
        matches!(observed.borrow_mut().pop(),Some(Intent::Pair{addr,pin,code}) if addr=="https://test.invalid:5555" && pin==fingerprint && code=="fixture-code")
    );

    for (action, confirmed) in [("Cancel", false), ("Forget Host", true)] {
        forms::hosts(mtm, &owner, &state, send.clone());
        click(&*sheet(&owner)?, "Forget Current Host…")?;
        until(|| {
            owner
                .attachedSheet()
                .and_then(|s| s.contentView())
                .is_some_and(|v| {
                    find(&v, &|b: &NSButton| b.title().to_string() == "Forget Host").is_some()
                })
        })?;
        click(&*sheet(&owner)?, action)?;
        until(|| owner.attachedSheet().is_none())?;
        assert_eq!(
            matches!(observed.borrow_mut().pop(), Some(Intent::Forget(0))),
            confirmed
        );
    }
    state.share = Some((
        "https://test.invalid:5555".into(),
        fingerprint.clone(),
        "fixture-code".into(),
    ));
    forms::sharing(mtm, &owner, &state);
    let share = sheet(&owner)?;
    let published = field::<NSTextField>(&share, "Certificate fingerprint")?;
    assert_eq!(published.stringValue().to_string(), fingerprint);
    assert!(published.isSelectable() && !published.isEditable());
    click(&share, "Done")?;
    until(|| owner.attachedSheet().is_none())?;
    forms::linked_hosts(mtm, &owner, &[], send.clone());
    click(&*sheet(&owner)?, "Accept Invitation…")?;
    until(|| owner.attachedSheet().is_none())?;
    assert!(matches!(
        observed.borrow_mut().pop(),
        Some(Intent::PrepareLink)
    ));
    forms::accept_invite(mtm, &owner, "https://this-host.invalid:7555", send.clone());
    until(|| {
        owner
            .attachedSheet()
            .is_some_and(|w| w.title().to_string() == "Accept Host Invitation")
    })?;
    let link = sheet(&owner)?;
    assert_eq!(
        field::<NSTextField>(&link, "Return address")?
            .stringValue()
            .to_string(),
        "https://this-host.invalid:7555"
    );
    for (name, value) in [
        ("Inviting address", "https://host-a.invalid:4000"),
        ("Return address", "https://host-b.invalid:5000"),
        ("Fingerprint", &fingerprint),
    ] {
        field::<NSTextField>(&link, name)?.setStringValue(&NSString::from_str(value));
    }
    field::<NSSecureTextField>(&link, "Invitation code")?
        .setStringValue(&NSString::from_str("fixture"));
    click(&link, "Link Hosts")?;
    until(|| owner.attachedSheet().is_none())?;
    assert!(
        matches!(observed.borrow_mut().pop(),Some(Intent::LinkHost(r)) if r.return_url=="https://host-b.invalid:5000"&&r.code=="fixture")
    );
    let demo = agent_chat_protocol::LinkInvite {
        host_id: "fixture".into(),
        name: "Fixture".into(),
        certificate_sha256: fingerprint,
        code: "fixture".into(),
        port: 443,
    };
    forms::link_invitation(mtm, &owner, &demo, "https://this-host.invalid:443");
    let invite = sheet(&owner)?;
    assert!(field::<NSTextField>(&invite, "Invitation code")?.isSelectable());
    click(&invite, "Done")?;
    until(|| owner.attachedSheet().is_none())?;
    let peer = agent_chat_protocol::LinkedHost {
        id: "peer-a".into(),
        name: "Build Mac".into(),
        url: "https://example.invalid:443".into(),
        certificate_sha256: demo.certificate_sha256,
    };
    for (title, confirmed) in [("Cancel", false), ("Unlink", true)] {
        forms::linked_hosts(mtm, &owner, std::slice::from_ref(&peer), send.clone());
        click(&*sheet(&owner)?, "Unlink Selected Host…")?;
        until(|| {
            owner
                .attachedSheet()
                .and_then(|s| s.contentView())
                .is_some_and(|v| {
                    find(&v, &|button: &NSButton| {
                        button.title().to_string() == "Unlink"
                    })
                    .is_some()
                })
        })?;
        click(&*sheet(&owner)?, title)?;
        until(|| owner.attachedSheet().is_none())?;
        assert_eq!(
            matches!(observed.borrow_mut().pop(),Some(Intent::UnlinkHost(id)) if id=="peer-a"),
            confirmed
        );
    }
    forms::open_project(mtm, &owner, send);
    until(|| {
        owner
            .attachedSheet()
            .is_some_and(|s| s.downcast_ref::<NSOpenPanel>().is_some())
    })?;
    let picker = owner
        .attachedSheet()
        .and_then(|s| s.downcast::<NSOpenPanel>().ok())
        .ok_or("missing NSOpenPanel")?;
    assert!(
        picker.canChooseDirectories()
            && !picker.canChooseFiles()
            && !picker.allowsMultipleSelection()
    );
    // SAFETY: the NSOpenPanel cancel action allows a nil sender on the main thread.
    #[expect(unsafe_code, reason = "exercise AppKit's native Cancel action")]
    unsafe {
        picker.cancel(None);
    }
    until(|| owner.attachedSheet().is_none())?;
    assert!(observed.borrow().is_empty());
    println!("AppKit forms passed create, pairing, folder picker, and confirmed-only forget");
    Ok(())
}
