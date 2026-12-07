use std::{cell::Cell, rc::Rc};

use agent_chat_client::{ClientState, Intent};
use agent_chat_protocol::{CommandId, CreateChat, ProviderInfo, WorkspaceMode};
use block2::RcBlock;
use objc2::{
    MainThreadMarker, MainThreadOnly,
    rc::{Retained, Weak},
};
use objc2_app_kit::{
    NSAccessibility, NSAlert, NSAlertSecondButtonReturn, NSBackingStoreType, NSButton, NSControl,
    NSFont, NSGridCellPlacement, NSGridRowAlignment, NSGridView, NSLayoutAttribute, NSMenu,
    NSMenuItem, NSModalResponseOK, NSOpenPanel, NSPanel, NSPopUpButton, NSSecureTextField,
    NSStackView, NSStackViewGravity, NSTextField, NSView, NSWindow, NSWindowStyleMask,
};
use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString};

use super::controls::{bind, button, column, inset, label, row};

type Send = Rc<dyn Fn(Intent)>;
const FORM_WIDTH: f64 = 440.0;
const MARGIN: f64 = 20.0;

fn ns(value: &str) -> Retained<NSString> {
    NSString::from_str(value)
}

/// Buttons outlive a render tick. Holding a weak panel here prevents the view
/// hierarchy and its button handlers from keeping a closed window alive.
struct Dismiss {
    panel: Weak<NSPanel>,
    started: Cell<bool>,
}

fn finish(dismiss: &Dismiss) -> Option<Retained<NSWindow>> {
    let panel = dismiss.panel.load()?;
    let owner = panel.sheetParent()?;
    if dismiss.started.replace(true) {
        return None;
    }
    owner.endSheet(&panel);
    Some(owner)
}

struct Sheet {
    panel: Retained<NSPanel>,
    dismiss: Rc<Dismiss>,
    body: Retained<NSStackView>,
    grid: Retained<NSGridView>,
    buttons: Retained<NSStackView>,
}

impl Sheet {
    fn new(mtm: MainThreadMarker, title: &str) -> Self {
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(mtm),
            NSRect::new(NSPoint::ZERO, NSSize::new(FORM_WIDTH + 2.0 * MARGIN, 240.0)),
            NSWindowStyleMask::Titled,
            NSBackingStoreType::Buffered,
            false,
        );
        panel.setTitle(&ns(title));
        let body = column(mtm, 16.0);
        inset(&body, MARGIN);
        body.setAlignment(NSLayoutAttribute::Leading);
        let heading = label(mtm, title);
        heading.setFont(Some(&NSFont::boldSystemFontOfSize(16.0)));
        body.addArrangedSubview(&heading);

        let grid = NSGridView::gridViewWithNumberOfColumns_rows(2, 0, mtm);
        grid.setColumnSpacing(12.0);
        grid.setRowSpacing(10.0);
        grid.setRowAlignment(NSGridRowAlignment::FirstBaseline);
        grid.columnAtIndex(0)
            .setXPlacement(NSGridCellPlacement::Trailing);
        grid.columnAtIndex(0).setWidth(132.0);
        grid.columnAtIndex(1)
            .setXPlacement(NSGridCellPlacement::Fill);
        grid.widthAnchor()
            .constraintEqualToConstant(FORM_WIDTH)
            .setActive(true);
        let buttons = row(mtm, 8.0);
        buttons
            .widthAnchor()
            .constraintEqualToConstant(FORM_WIDTH)
            .setActive(true);
        Self {
            dismiss: Rc::new(Dismiss {
                panel: Weak::from_retained(&panel),
                started: Cell::new(false),
            }),
            panel,
            body,
            grid,
            buttons,
        }
    }

    fn message(&self, mtm: MainThreadMarker, message: &str) {
        let note = NSTextField::wrappingLabelWithString(&ns(message), mtm);
        note.setPreferredMaxLayoutWidth(FORM_WIDTH);
        note.widthAnchor()
            .constraintEqualToConstant(FORM_WIDTH)
            .setActive(true);
        self.body.addArrangedSubview(&note);
    }

    fn field(&self, mtm: MainThreadMarker, name: &str, control: &NSControl) {
        let caption = label(mtm, name);
        control.setAccessibilityLabel(Some(&ns(name)));
        self.grid
            .addRowWithViews(&NSArray::<NSView>::from_slice(&[&caption, control]));
    }

    fn actions(&self, mtm: MainThreadMarker, cancel: &str) {
        let weak = self.dismiss.clone();
        let button = button(mtm, cancel, move || {
            finish(&weak);
        });
        button.setKeyEquivalent(&ns(if cancel == "Done" { "\r" } else { "\u{1b}" }));
        self.buttons
            .addView_inGravity(&button, NSStackViewGravity::Trailing);
    }

    fn action(
        &self,
        mtm: MainThreadMarker,
        title: &str,
        action: impl Fn() + 'static,
    ) -> Retained<NSButton> {
        let button = button(mtm, title, action);
        self.buttons
            .addView_inGravity(&button, NSStackViewGravity::Trailing);
        button
    }

    fn present(self, owner: &NSWindow) {
        if self.grid.numberOfRows() > 0 {
            self.body.addArrangedSubview(&self.grid);
        }
        self.body.addArrangedSubview(&self.buttons);
        self.panel.setContentView(Some(&self.body));
        let fit = self.body.fittingSize();
        self.panel.setContentSize(NSSize::new(
            FORM_WIDTH + 2.0 * MARGIN,
            fit.height.max(100.0),
        ));
        owner.beginSheet_completionHandler(&self.panel, None);
    }
}

fn editor(mtm: MainThreadMarker, hint: &str) -> Retained<NSTextField> {
    let field = NSTextField::textFieldWithString(&ns(""), mtm);
    field.setPlaceholderString(Some(&ns(hint)));
    field
}

fn popup(mtm: MainThreadMarker) -> Retained<NSPopUpButton> {
    let control =
        NSPopUpButton::initWithFrame_pullsDown(NSPopUpButton::alloc(mtm), NSRect::ZERO, false);
    control.setAutoenablesItems(false);
    control
}

fn choices<'a>(
    mtm: MainThreadMarker,
    control: &NSPopUpButton,
    values: impl IntoIterator<Item = (&'a str, bool)>,
    selection: Option<usize>,
) {
    let menu = NSMenu::new(mtm);
    menu.setAutoenablesItems(false);
    // Separate menu items preserve provider IDs by index even for identical titles.
    for (name, enabled) in values {
        let item = NSMenuItem::new(mtm);
        item.setTitle(&ns(name));
        item.setEnabled(enabled);
        menu.addItem(&item);
    }
    control.setMenu(Some(&menu));
    control.selectItemAtIndex(
        selection
            .and_then(|i| isize::try_from(i).ok())
            .unwrap_or(-1),
    );
}

fn index(control: &NSPopUpButton) -> Option<usize> {
    usize::try_from(control.indexOfSelectedItem()).ok()
}

fn provider_options(
    mtm: MainThreadMarker,
    provider: Option<&ProviderInfo>,
    model: &NSPopUpButton,
    mode: &NSPopUpButton,
) {
    for (control, options) in [
        (model, provider.map(|p| &p.models)),
        (mode, provider.map(|p| &p.modes)),
    ] {
        let values = options.into_iter().flatten().map(|v| (v.as_str(), true));
        choices(
            mtm,
            control,
            std::iter::once(("Provider Default", true)).chain(values),
            Some(0),
        );
        control.setEnabled(options.is_some_and(|v| !v.is_empty()));
    }
}

pub(super) fn new_chat(mtm: MainThreadMarker, owner: &NSWindow, state: &ClientState, send: Send) {
    if state.busy || owner.attachedSheet().is_some() {
        return;
    }
    let Some(host) = &state.host else {
        return hosts(mtm, owner, state, send);
    };
    let sheet = Sheet::new(mtm, "New Chat");
    let project = popup(mtm);
    choices(
        mtm,
        &project,
        host.projects.iter().map(|p| (p.name.as_str(), true)),
        (!host.projects.is_empty()).then_some(0),
    );
    let agent = popup(mtm);
    let first = host.providers.iter().position(|p| p.available);
    choices(
        mtm,
        &agent,
        host.providers
            .iter()
            .map(|p| (p.name.as_str(), p.available)),
        first,
    );
    let model = popup(mtm);
    let mode = popup(mtm);
    provider_options(
        mtm,
        first.and_then(|i| host.providers.get(i)),
        &model,
        &mode,
    );
    let providers = Rc::new(host.providers.clone());
    bind(mtm, &agent, {
        let (agent, providers, model, mode) = (
            Weak::from_retained(&agent),
            providers.clone(),
            model.clone(),
            mode.clone(),
        );
        move || {
            let selected = agent.load().and_then(|a| index(&a));
            provider_options(mtm, selected.and_then(|i| providers.get(i)), &model, &mode);
        }
    });
    let workspace = popup(mtm);
    choices(
        mtm,
        &workspace,
        [
            ("New Git Worktree", true),
            ("Existing Project Folder", true),
        ],
        Some(0),
    );
    let title = editor(mtm, "Optional");
    for (name, control) in [
        ("Project", &*project as &NSControl),
        ("Agent", &agent),
        ("Model", &model),
        ("Mode", &mode),
        ("Working directory", &workspace),
        ("Chat title", &title),
    ] {
        sheet.field(mtm, name, control);
    }
    let has_project = !host.projects.is_empty();
    if !has_project {
        sheet.message(
            mtm,
            if state.local {
                "Open a project folder to start a chat."
            } else {
                "Open a project folder on the host to start a chat."
            },
        );
    }
    if first.is_none() {
        sheet.message(
            mtm,
            "Install an agent and sign in on the host to start a chat.",
        );
    }
    if state.local {
        let weak = sheet.dismiss.clone();
        let send = send.clone();
        let add = button(mtm, "Open Project…", move || {
            if let Some(owner) = finish(&weak) {
                open_project(mtm, &owner, send.clone());
            }
        });
        sheet
            .buttons
            .addView_inGravity(&add, NSStackViewGravity::Leading);
    }
    sheet.actions(mtm, "Cancel");
    sheet.panel.setInitialFirstResponder(Some(&title));
    let weak = sheet.dismiss.clone();
    let projects = host.projects.clone();
    let start = sheet.action(mtm, "Start Chat", move || {
        let Some(project) = index(&project).and_then(|i| projects.get(i)) else {
            return;
        };
        let Some(p) = index(&agent)
            .and_then(|i| providers.get(i))
            .filter(|p| p.available)
        else {
            return;
        };
        let select = |popup: &NSPopUpButton, items: &[String]| {
            index(popup)
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| items.get(i))
                .cloned()
        };
        let requested = title.stringValue().to_string();
        let create = CreateChat {
            command_id: CommandId::new(),
            project_id: project.id.clone(),
            provider_id: p.id.clone(),
            title: if requested.trim().is_empty() {
                format!("{} chat", p.name)
            } else {
                requested.trim().into()
            },
            workspace: if index(&workspace) == Some(1) {
                WorkspaceMode::Existing
            } else {
                WorkspaceMode::Worktree
            },
            model: select(&model, &p.models),
            mode: select(&mode, &p.modes),
        };
        if finish(&weak).is_some() {
            send(Intent::Create(create));
        }
    });
    start.setEnabled(first.is_some() && has_project && state.online);
    start.setKeyEquivalent(&ns("\r"));
    sheet.present(owner);
}

pub(super) fn open_project(mtm: MainThreadMarker, owner: &NSWindow, send: Send) {
    let picker = NSOpenPanel::openPanel(mtm);
    picker.setTitle(Some(&ns("Open Project")));
    picker.setCanChooseDirectories(true);
    picker.setCanChooseFiles(false);
    picker.setAllowsMultipleSelection(false);
    picker.setCanCreateDirectories(false);
    picker.setPrompt(Some(&ns("Open Project")));
    let panel = picker.clone();
    let completion = RcBlock::new(move |result| {
        if result == NSModalResponseOK
            && let Some(url) = panel.URL()
            && let Some(path) = url.path()
        {
            send(Intent::Register(path.to_string()));
        }
    });
    picker.beginSheetModalForWindow_completionHandler(owner, &completion);
}

pub(super) fn pair(mtm: MainThreadMarker, owner: &NSWindow, send: Send) {
    let sheet = Sheet::new(mtm, "Connect to a Host");
    sheet.message(mtm,"On the other desktop, open Manage Hosts and choose Allow Device Pairing. Enter its address, fingerprint, and one-time code.");
    let address = editor(mtm, "https://computer:port");
    let fingerprint = editor(mtm, "SHA-256 fingerprint");
    let code = NSSecureTextField::new(mtm);
    code.setEditable(true);
    code.setSelectable(true);
    code.setBezeled(true);
    code.setPlaceholderString(Some(&ns("One-time code")));
    sheet.field(mtm, "Host address", &address);
    sheet.field(mtm, "Certificate fingerprint", &fingerprint);
    sheet.field(mtm, "Pairing code", &code);
    sheet.panel.setInitialFirstResponder(Some(&address));
    sheet.actions(mtm, "Cancel");
    let panel = sheet.dismiss.clone();
    let pair = sheet.action(mtm, "Connect", move || {
        let addr = address.stringValue().to_string();
        let pin = fingerprint.stringValue().to_string();
        let secret = code.stringValue().to_string();
        if let Some(field) = [
            (&*address, &addr),
            (&*fingerprint, &pin),
            (&*code as &NSTextField, &secret),
        ]
        .into_iter()
        .find_map(|(field, value)| value.trim().is_empty().then_some(field))
        {
            if let Some(panel) = panel.panel.load() {
                panel.makeFirstResponder(Some(field));
            }
            return;
        }
        if finish(&panel).is_some() {
            send(Intent::Pair {
                addr: addr.trim().into(),
                pin: pin.trim().into(),
                code: secret.trim().into(),
            });
        }
    });
    pair.setKeyEquivalent(&ns("\r"));
    sheet.present(owner);
}

pub(super) fn sharing(mtm: MainThreadMarker, owner: &NSWindow, state: &ClientState) {
    let Some((address, fingerprint, code)) = &state.share else {
        return;
    };
    let sheet = Sheet::new(mtm, "Pair a Device");
    sheet.message(mtm,"Choose Connect to a Host on the other device and enter these details. The code is valid for one device.");
    for (name, value) in [
        ("Host address", address),
        ("Certificate fingerprint", fingerprint),
        ("Pairing code", code),
    ] {
        let field = NSTextField::wrappingLabelWithString(&ns(value), mtm);
        field.setLineBreakMode(objc2_app_kit::NSLineBreakMode::ByCharWrapping);
        field.setPreferredMaxLayoutWidth(FORM_WIDTH - 144.0);
        field.setSelectable(true);
        sheet.field(mtm, name, &field);
    }
    sheet.actions(mtm, "Done");
    sheet.present(owner);
}

fn confirm_forget(mtm: MainThreadMarker, owner: &NSWindow, name: &str, index: usize, send: Send) {
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&ns(&format!("Forget {name}?")));
    alert.setInformativeText(&ns(
        "This device will need to pair again to reconnect. Chats and projects stay on the host.",
    ));
    alert.addButtonWithTitle(&ns("Cancel"));
    let forget = alert.addButtonWithTitle(&ns("Forget Host"));
    forget.setHasDestructiveAction(true);
    let completion = RcBlock::new(move |response| {
        if response == NSAlertSecondButtonReturn {
            send(Intent::Forget(index));
        }
    });
    alert.beginSheetModalForWindow_completionHandler(owner, Some(&completion));
}

pub(super) fn hosts(mtm: MainThreadMarker, owner: &NSWindow, state: &ClientState, send: Send) {
    if state.busy || owner.attachedSheet().is_some() {
        return;
    }
    let sheet = Sheet::new(mtm, "Manage Hosts");
    if !state.hosts.is_empty() {
        let saved = popup(mtm);
        choices(
            mtm,
            &saved,
            state.hosts.iter().map(|name| (name.as_str(), true)),
            state.index.or(Some(0)),
        );
        let controls = row(mtm, 8.0);
        controls.addArrangedSubview(&saved);
        let panel = sheet.dismiss.clone();
        let select = send.clone();
        let connect = button(mtm, "Connect", move || {
            if let Some(i) = index(&saved)
                && finish(&panel).is_some()
            {
                select(Intent::SelectHost(i));
            }
        });
        controls.addArrangedSubview(&connect);
        sheet.grid.addRowWithViews(&NSArray::<NSView>::from_slice(&[
            &label(mtm, "Saved hosts"),
            &controls,
        ]));
    } else {
        sheet.message(
            mtm,
            "Open a project on this Mac, or connect to a host that already has your projects.",
        );
    }
    let connections = row(mtm, 8.0);
    let panel = sheet.dismiss.clone();
    let pair_send = send.clone();
    connections.addArrangedSubview(&button(mtm, "Connect to a Host…", move || {
        if let Some(owner) = finish(&panel) {
            pair(mtm, &owner, pair_send.clone());
        }
    }));
    if let Some((i, name)) = state
        .index
        .and_then(|i| state.hosts.get(i).map(|n| (i, n.clone())))
        .filter(|_| !state.local)
    {
        let panel = sheet.dismiss.clone();
        let forget = send.clone();
        connections.addArrangedSubview(&button(mtm, "Forget Current Host…", move || {
            if let Some(owner) = finish(&panel) {
                confirm_forget(mtm, &owner, &name, i, forget.clone());
            }
        }));
    }
    sheet.grid.addRowWithViews(&NSArray::<NSView>::from_slice(&[
        &label(mtm, "Connections"),
        &connections,
    ]));
    if state.hosts_locked {
        let panel = sheet.dismiss.clone();
        let unlock = send.clone();
        let button = button(mtm, "Unlock Saved Hosts", move || {
            if finish(&panel).is_some() {
                unlock(Intent::UnlockHosts);
            }
        });
        sheet.grid.addRowWithViews(&NSArray::<NSView>::from_slice(&[
            &label(mtm, "Keychain"),
            &button,
        ]));
    }
    let local = row(mtm, 8.0);
    let panel = sheet.dismiss.clone();
    let register = send.clone();
    local.addArrangedSubview(&button(mtm, "Open Project…", move || {
        if let Some(owner) = finish(&panel) {
            open_project(mtm, &owner, register.clone());
        }
    }));
    if state.local && state.online {
        let panel = sheet.dismiss.clone();
        let peers = send.clone();
        let link = button(mtm, "Link Hosts…", move || {
            if finish(&panel).is_some() {
                peers(Intent::LinkedHosts);
            }
        });
        sheet.grid.addRowWithViews(&NSArray::<NSView>::from_slice(&[
            &label(mtm, "Agent messaging"),
            &link,
        ]));
        let panel = sheet.dismiss.clone();
        local.addArrangedSubview(&button(mtm, "Allow Device Pairing…", move || {
            if finish(&panel).is_some() {
                send(Intent::Share);
            }
        }));
    }
    sheet.grid.addRowWithViews(&NSArray::<NSView>::from_slice(&[
        &label(mtm, "This Mac"),
        &local,
    ]));
    sheet.actions(mtm, "Done");
    sheet.present(owner);
}

pub(super) fn linked_hosts(
    mtm: MainThreadMarker,
    owner: &NSWindow,
    peers: &[agent_chat_protocol::LinkedHost],
    send: Send,
) {
    let sheet = Sheet::new(mtm, "Link Hosts");
    sheet.message(mtm,"Link two hosts so their agents can send messages to each other. Both hosts need a reachable HTTPS address.");
    if !peers.is_empty() {
        let select = popup(mtm);
        choices(
            mtm,
            &select,
            peers.iter().map(|p| (p.name.as_str(), true)),
            Some(0),
        );
        sheet.field(mtm, "Linked hosts", &select);
        let remove = send.clone();
        let peers = peers.to_vec();
        let panel = sheet.dismiss.clone();
        let unlink = button(mtm, "Unlink Selected Host…", move || {
            let Some(peer) = index(&select).and_then(|i| peers.get(i)) else {
                return;
            };
            let Some(owner) = finish(&panel) else {
                return;
            };
            let alert = NSAlert::new(mtm);
            alert.setMessageText(&ns(&format!("Unlink {}?", peer.name)));
            alert.setInformativeText(&ns(
                "Agents on these hosts will lose permission to exchange messages.",
            ));
            alert.addButtonWithTitle(&ns("Cancel"));
            alert
                .addButtonWithTitle(&ns("Unlink"))
                .setHasDestructiveAction(true);
            let (remove, id) = (remove.clone(), peer.id.clone());
            alert.beginSheetModalForWindow_completionHandler(
                &owner,
                Some(&RcBlock::new(move |r| {
                    if r == NSAlertSecondButtonReturn {
                        remove(Intent::UnlinkHost(id.clone()));
                    }
                })),
            );
        });
        sheet.body.addArrangedSubview(&unlink);
    } else {
        sheet.message(mtm, "No hosts linked.");
    }
    let panel = sheet.dismiss.clone();
    let invite = send.clone();
    sheet.action(mtm, "Create Invitation", move || {
        if finish(&panel).is_some() {
            invite(Intent::InviteHost);
        }
    });
    let panel = sheet.dismiss.clone();
    sheet.action(mtm, "Accept Invitation…", move || {
        if finish(&panel).is_some() {
            send(Intent::PrepareLink);
        }
    });
    sheet.actions(mtm, "Done");
    sheet.present(owner);
}

pub(super) fn link_invitation(
    mtm: MainThreadMarker,
    owner: &NSWindow,
    inv: &agent_chat_protocol::LinkInvite,
    address: &str,
) {
    let sheet = Sheet::new(mtm, "Host Link Invitation");
    sheet.message(mtm,"On the other host choose Link Hosts, then Accept Invitation. Use an address that computer can reach.");
    for (name, value) in [
        ("Inviting address", address.to_owned()),
        ("Fingerprint", inv.certificate_sha256.clone()),
        ("Invitation code", inv.code.clone()),
    ] {
        let field = NSTextField::wrappingLabelWithString(&ns(&value), mtm);
        field.setSelectable(true);
        field.setLineBreakMode(objc2_app_kit::NSLineBreakMode::ByCharWrapping);
        field.setPreferredMaxLayoutWidth(FORM_WIDTH - 144.);
        sheet.field(mtm, name, &field);
    }
    sheet.actions(mtm, "Done");
    sheet.present(owner);
}

pub(super) fn accept_invite(mtm: MainThreadMarker, owner: &NSWindow, address: &str, send: Send) {
    let sheet = Sheet::new(mtm, "Accept Host Invitation");
    let remote = editor(mtm, "https://other-host:port");
    let pin = editor(mtm, "SHA-256 fingerprint");
    let code = NSSecureTextField::new(mtm);
    code.setEditable(true);
    code.setSelectable(true);
    code.setBezeled(true);
    let local = editor(mtm, "https://this-host:port");
    local.setStringValue(&ns(address));
    sheet.field(mtm, "Inviting address", &remote);
    sheet.field(mtm, "Fingerprint", &pin);
    sheet.field(mtm, "Invitation code", &code);
    sheet.field(mtm, "Return address", &local);
    sheet.message(
        mtm,
        "Enter this host’s address as it is reachable from the inviting host.",
    );
    sheet.panel.setInitialFirstResponder(Some(&remote));
    sheet.actions(mtm, "Cancel");
    let panel = sheet.dismiss.clone();
    sheet.action(mtm, "Link Hosts", move || {
        for field in [&*remote, &*pin, &*code as &NSTextField, &*local] {
            if field.stringValue().to_string().trim().is_empty() {
                if let Some(p) = panel.panel.load() {
                    p.makeFirstResponder(Some(field));
                }
                return;
            }
        }
        if finish(&panel).is_some() {
            send(Intent::LinkHost(agent_chat_protocol::LinkPeer {
                url: remote.stringValue().to_string().trim().into(),
                certificate_sha256: pin.stringValue().to_string().trim().into(),
                code: code.stringValue().to_string().trim().into(),
                return_url: local.stringValue().to_string().trim().into(),
            }));
        }
    });
    sheet.present(owner);
}
