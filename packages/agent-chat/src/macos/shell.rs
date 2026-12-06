use super::{
    chat::ChatPanel,
    controls::{button, column, inset, label, pin, row},
    forms, menu,
    sidebar::Sidebar,
    with_shell,
};
use agent_chat_client::{ClientState, Intent, Update};
use objc2::{
    MainThreadMarker, MainThreadOnly,
    rc::{Retained, Weak},
};
use objc2_app_kit::*;
use objc2_foundation::{NSSize, NSString};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::mpsc::Sender,
};

const INSPECTOR_WIDTH: f64 = 250.;
const INSPECTOR_MIN_CONVERSATION: f64 = 520.;
#[derive(Clone, Copy, PartialEq)]
enum Presentation {
    Closed,
    Docked,
    Popover,
}

pub(super) struct Shell {
    profile: Option<agent_chat_client::ClientProfile>,
    resume_reading: RefCell<
        Option<(
            agent_chat_protocol::ChatId,
            agent_chat_client::ReadingPosition,
        )>,
    >,
    pub(super) window: Retained<NSWindow>,
    _controller: Retained<NSWindowController>,
    split: Retained<NSSplitViewController>,
    inspector: Retained<NSSplitViewItem>,
    popover: Retained<NSPopover>,
    presentation: Cell<Presentation>,
    return_focus: RefCell<Option<Weak<NSResponder>>>,
    _inspector_keys: menu::InspectorKeys,
    resize_queued: Cell<bool>,
    compact_sidebar: Cell<bool>,
    collapsed_for_width: Cell<bool>,
    sidebar: Sidebar,
    inbox: super::inbox::Inbox,
    inbox_open: Cell<bool>,
    inbox_focus: RefCell<Option<Weak<NSResponder>>>,
    chat: RefCell<ChatPanel>,
    welcome: Retained<NSView>,
    welcome_actions: [Retained<NSButton>; 3],
    explanation: Retained<NSTextField>,
    notice_bar: Retained<NSStackView>,
    message: Retained<NSTextField>,
    retry: Retained<NSButton>,
    reconnect: Retained<NSButton>,
    state: RefCell<ClientState>,
    tx: Sender<Intent>,
    pending_reveal: RefCell<Option<(agent_chat_protocol::ChatId, u64)>>,
    usage_invalidated: Cell<bool>,
    last_read: RefCell<Option<(agent_chat_protocol::ChatId, u64)>>,
}

fn sender() -> Rc<dyn Fn(Intent)> {
    Rc::new(|i| with_shell(|s| s.dispatch(i)))
}

impl Shell {
    pub(super) fn new(
        mtm: MainThreadMarker,
        delegate: &menu::Delegate,
        tx: Sender<Intent>,
        profile: Option<agent_chat_client::ClientProfile>,
    ) -> Self {
        let split = NSSplitViewController::new(mtm);
        let sidebar = Sidebar::new(mtm);
        let nav = NSViewController::new(mtm);
        nav.setView(&sidebar.view);
        let list_item = NSSplitViewItem::sidebarWithViewController(&nav);
        list_item.setMinimumThickness(184.);
        list_item.setMaximumThickness(350.);
        list_item.setPreferredThicknessFraction(0.245);
        split.addSplitViewItem(&list_item);

        let detail = NSViewController::new(mtm);
        let body = column(mtm, 0.);
        let content = NSView::new(mtm);
        body.addArrangedSubview(&content);
        content
            .widthAnchor()
            .constraintEqualToAnchor(&body.widthAnchor())
            .setActive(true);
        let mut chat = ChatPanel::new(
            mtm,
            sender(),
            Rc::new(|message| with_shell(|s| s.notice(message))),
        );
        chat.enable_disclosure(|sequence| with_shell(|shell| shell.open_activity(sequence)));
        chat.on_inspector_jump(Rc::new(|sequence| {
            with_shell(|s| {
                if s.presentation.get() == Presentation::Popover {
                    s.presentation.set(Presentation::Closed);
                    s.popover.close();
                }
                s.chat.borrow().reveal(sequence);
            })
        }));
        pin(&chat.view, &content);
        let welcome = NSView::new(mtm);
        pin(&welcome, &content);
        let inbox = super::inbox::Inbox::new(mtm);
        pin(&inbox.view, &content);
        let landing = column(mtm, 12.);
        landing.setAlignment(NSLayoutAttribute::CenterX);
        let title = label(mtm, "Start a conversation");
        title.setFont(Some(&NSFont::boldSystemFontOfSize(22.)));
        landing.addArrangedSubview(&title);
        let explanation = NSTextField::wrappingLabelWithString(
            &NSString::from_str("Open a project or connect to the Mac or PC running your agents."),
            mtm,
        );
        explanation.setTextColor(Some(&NSColor::secondaryLabelColor()));
        explanation.setAlignment(NSTextAlignment::Center);
        landing.addArrangedSubview(&explanation);
        let buttons = row(mtm, 8.);
        let open = button(mtm, "Open Project…", || with_shell(|s| s.open_project()));
        let pair = button(mtm, "Connect a Host…", || with_shell(|s| s.pair()));
        let new = button(mtm, "New Chat…", || with_shell(|s| s.new_chat()));
        for item in [&open, &pair, &new] {
            buttons.addArrangedSubview(item);
        }
        landing.addArrangedSubview(&buttons);
        landing.setTranslatesAutoresizingMaskIntoConstraints(false);
        welcome.addSubview(&landing);
        landing
            .centerXAnchor()
            .constraintEqualToAnchor(&welcome.centerXAnchor())
            .setActive(true);
        landing
            .centerYAnchor()
            .constraintEqualToAnchor(&welcome.centerYAnchor())
            .setActive(true);
        landing
            .widthAnchor()
            .constraintLessThanOrEqualToConstant(400.)
            .setActive(true);
        landing
            .widthAnchor()
            .constraintLessThanOrEqualToAnchor_constant(&welcome.widthAnchor(), -40.)
            .setActive(true);

        let notice_bar = row(mtm, 8.);
        inset(&notice_bar, 10.);
        let message = NSTextField::wrappingLabelWithString(&NSString::from_str(""), mtm);
        let retry = button(mtm, "Retry", || with_shell(|s| s.dispatch(Intent::Retry)));
        let reconnect = button(mtm, "Reconnect", || {
            with_shell(|s| s.dispatch(Intent::Reconnect))
        });
        let dismiss = button(mtm, "Dismiss", || {
            with_shell(|s| {
                s.state.borrow_mut().retry = false;
                s.notice(String::new());
            })
        });
        notice_bar.addArrangedSubview(&message);
        for b in [&retry, &reconnect, &dismiss] {
            notice_bar.addArrangedSubview(b);
        }
        body.addArrangedSubview(&notice_bar);
        notice_bar
            .widthAnchor()
            .constraintEqualToAnchor(&body.widthAnchor())
            .setActive(true);
        detail.setView(&body);
        let detail_item = NSSplitViewItem::splitViewItemWithViewController(&detail);
        detail_item.setMinimumThickness(400.);
        split.addSplitViewItem(&detail_item);
        let inspector_controller = NSViewController::new(mtm);
        inspector_controller.setView(&NSView::new(mtm));
        let inspector = NSSplitViewItem::inspectorWithViewController(&inspector_controller);
        inspector.setMinimumThickness(INSPECTOR_WIDTH);
        inspector.setMaximumThickness(INSPECTOR_WIDTH);
        inspector.setCollapseBehavior(
            NSSplitViewItemCollapseBehavior::PreferResizingSiblingsWithFixedSplitView,
        );
        inspector.setCanCollapseFromWindowResize(false);
        inspector.setCollapsed(true);
        split.addSplitViewItem(&inspector);
        let popover = NSPopover::new(mtm);
        let popped = NSViewController::new(mtm);
        popped.setView(&NSView::new(mtm));
        popover.setContentViewController(Some(&popped));
        popover.setBehavior(NSPopoverBehavior::Transient);
        popover.setDelegate(Some(objc2::runtime::ProtocolObject::from_ref(delegate)));
        popover.setContentSize(NSSize::new(320., 400.));
        delegate.observe_detail(&body);
        let window = NSWindow::windowWithContentViewController(&split);
        window.setTitle(&NSString::from_str("Agent Chat"));
        window.setContentMinSize(NSSize::new(680., 440.));
        window.setContentSize(NSSize::new(1020., 680.));
        window.setToolbar(Some(&menu::toolbar(mtm, delegate)));
        window.setToolbarStyle(NSWindowToolbarStyle::Unified);
        window.center();
        let controller =
            NSWindowController::initWithWindow(NSWindowController::alloc(mtm), Some(&window));
        controller.setShouldCascadeWindows(false);
        if let Some(profile) = &profile {
            if let Some(scope) = profile.development_scope() {
                if objc2_foundation::NSBundle::mainBundle()
                    .bundleIdentifier()
                    .is_some()
                {
                    controller.setWindowFrameAutosaveName(&NSString::from_str(&format!(
                        "AgentChatWindow.{scope}"
                    )));
                }
            } else {
                super::placement::restore(mtm, &window, &controller);
            }
        }
        let result = Self {
            profile,
            resume_reading: Default::default(),
            window,
            _controller: controller,
            split,
            inspector,
            popover,
            return_focus: RefCell::new(None),
            resize_queued: Cell::new(false),
            presentation: Cell::new(Presentation::Closed),
            compact_sidebar: Cell::new(false),
            collapsed_for_width: Cell::new(false),
            _inspector_keys: menu::InspectorKeys::install(),
            sidebar,
            inbox,
            inbox_open: Cell::new(false),
            inbox_focus: Default::default(),
            chat: RefCell::new(chat),
            welcome,
            welcome_actions: [open, pair, new],
            explanation,
            notice_bar,
            message,
            retry,
            reconnect,
            state: RefCell::new(ClientState::default()),
            tx,
            pending_reveal: RefCell::new(None),
            usage_invalidated: Cell::new(false),
            last_read: RefCell::new(None),
        };
        result.render();
        result
    }
    pub(super) fn checkpoint(&self) -> bool {
        let Some(profile) = self.profile.as_ref() else {
            return true;
        };
        let state = self.state.borrow();
        if state.restoring {
            return true;
        }
        let Some(host) = state.host_identity.clone() else {
            return true;
        };
        let panel = self.chat.borrow();
        let (draft, edited) = panel.checkpoint_draft();
        let selected = state.selected.as_ref().map(|c| c.id.clone());
        let unsaved = (selected.is_some()
            && state.stored_draft.as_ref() != Some(&draft)
            && (edited || state.stored_draft.is_some()))
        .then_some(draft);
        let saved = agent_chat_client::SavedWindow {
            host,
            chat: selected,
            reading: panel.checkpoint_reading(),
            unsaved,
        };
        drop(panel);
        drop(state);
        match profile.save_window(&saved) {
            Ok(()) => true,
            Err(error) => {
                self.notice(format!("Could not save the open conversation: {error}"));
                false
            }
        }
    }

    pub(super) fn dispatch(&self, i: Intent) {
        if matches!(i, Intent::Files(..)) {
            if self.tx.send(i).is_err() {
                dispatch2::DispatchQueue::main().exec_async(|| {
                    with_shell(|s| {
                        s.notice("The connection worker stopped. Reopen Agent Chat.".into())
                    })
                });
            }
            return;
        }
        if let Intent::SaveDraft(id, draft) = &i {
            let mut state = self.state.borrow_mut();
            let changed = state.selected.as_ref().is_some_and(|c| &c.id == id)
                && state.draft_parts != draft.parts;
            if state.selected.as_ref().is_some_and(|c| &c.id == id) {
                state.draft.clone_from(&draft.text);
                state.draft_parts.clone_from(&draft.parts);
            }
            state.dispatch(&self.tx, i);
            // Composer callbacks may still borrow their local target; refresh attached chips after the callback returns.
            if changed {
                dispatch2::DispatchQueue::main().exec_async(|| with_shell(|s| s.render()));
            }
            return;
        }
        self.state.borrow_mut().dispatch(&self.tx, i);
        self.render();
    }
    fn notice(&self, message: String) {
        self.state.borrow_mut().notice = message;
        self.render();
    }
    pub(super) fn apply(&self, mut update: Update) {
        if let Update::StoredDraft { .. } = &update {
            self.state.borrow_mut().apply(update);
            return;
        }
        if let Update::Restore {
            chat,
            reading,
            unsaved,
        } = &mut update
        {
            if self
                .state
                .borrow()
                .selected
                .as_ref()
                .is_none_or(|c| &c.id != chat)
            {
                return;
            }
            if unsaved
                .as_ref()
                .is_some_and(|d| !self.chat.borrow().restore_draft(chat, d))
            {
                *unsaved = None;
            }
            self.resume_reading
                .replace(Some((chat.clone(), reading.clone())));
        }
        if let Update::Preview { chat, file, bytes } = &update {
            let selected = self
                .state
                .borrow()
                .selected
                .as_ref()
                .is_some_and(|c| &c.id == chat);
            if selected && let Err(error) = super::preview::show(&self.window, file, bytes) {
                self.notice(error);
            }
        }
        let added = if let Update::Uploaded { chat, file } = &update {
            Some((chat.clone(), file.clone()))
        } else {
            None
        };
        match &update {
            Update::LinkedHosts(peers) => {
                forms::linked_hosts(self.window.mtm(), &self.window, peers, sender())
            }
            Update::LinkInvitation(invite, address) => {
                forms::link_invitation(self.window.mtm(), &self.window, invite, address)
            }
            Update::LinkAddress(address) => {
                forms::accept_invite(self.window.mtm(), &self.window, address, sender())
            }
            Update::RevealAttention(chat, seq) => {
                self.pending_reveal.replace(Some((chat.clone(), *seq)));
                self.inbox_open.set(false);
                self.inbox_focus.take();
            }
            Update::Draft { chat, draft } => {
                if !self.chat.borrow().restore_draft(chat, draft) {
                    return;
                }
            }
            Update::SubmittedParts { chat, parts } => self.chat.borrow().submitted(chat, parts),
            Update::Open(_) => {
                self.resume_reading.take();
            }
            Update::Connecting { .. } | Update::Closed => {
                self.resume_reading.take();
                self.pending_reveal.take();
                self.last_read.take();
            }
            _ => {}
        }
        if let Update::Accepted(Some(text)) = &update {
            self.chat.borrow().accepted(text);
        }
        let sharing = matches!(&update, Update::Sharing { .. });
        let opened = matches!(update, Update::Open(_));
        if opened || matches!(update, Update::Connecting { .. } | Update::Closed) {
            self.usage_invalidated.set(false);
        }
        if let Update::UsageInvalidated(chat) = &update
            && self
                .state
                .borrow()
                .selected
                .as_ref()
                .is_some_and(|c| c.id == *chat)
        {
            self.usage_invalidated.set(true);
        }
        self.state.borrow_mut().apply(update);
        if opened || self.usage_invalidated.get() {
            let mut s = self.state.borrow_mut();
            if s.online
                && !s.usage_loading
                && let Some((host, provider_id)) = s
                    .host_identity
                    .clone()
                    .zip(s.selected.as_ref().map(|c| c.provider_id.clone()))
            {
                let force = self.usage_invalidated.replace(false);
                s.dispatch(
                    &self.tx,
                    Intent::RefreshUsage {
                        host,
                        provider_id,
                        force,
                    },
                );
            }
        }
        if let Some((chat, file)) = added {
            self.chat.borrow().uploaded(&chat, &file);
        }
        self.render();
        let can_restore = {
            let s = self.state.borrow();
            self.resume_reading
                .borrow()
                .as_ref()
                .is_some_and(|(id, position)| {
                    s.selected.as_ref().is_some_and(|c| &c.id == id)
                        && match position {
                            agent_chat_client::ReadingPosition::Latest => true,
                            agent_chat_client::ReadingPosition::Event { sequence, .. } => {
                                s.sequence >= *sequence
                            }
                        }
                })
        };
        if can_restore && let Some((_, position)) = self.resume_reading.take() {
            self.split.view().layoutSubtreeIfNeeded();
            let chat = self.chat.borrow();
            chat.adjust_measure(chat.view.bounds().size.width);
            chat.resume_reading(&position);
        }
        let ready = {
            let s = self.state.borrow();
            self.pending_reveal
                .borrow()
                .as_ref()
                .filter(|(id, seq)| {
                    s.selected.as_ref().is_some_and(|c| &c.id == id) && s.sequence >= *seq
                })
                .map(|(_, seq)| *seq)
        };
        if let Some(seq) = ready {
            self.pending_reveal.take();
            self.chat.borrow().reveal(seq);
        }
        self.mark_read();
        if sharing {
            forms::sharing(self.window.mtm(), &self.window, &self.state.borrow());
        }
    }
    fn render(&self) {
        let state = self.state.borrow();
        self.sidebar.update(&state, self.inbox_open.get());
        self.inbox.view.setHidden(!self.inbox_open.get());
        if self.inbox_open.get() {
            self.inbox.update(&state);
        }
        self.chat.borrow_mut().update(&state);
        self.chat
            .borrow()
            .view
            .setHidden(state.selected.is_none() || self.inbox_open.get());
        self.welcome
            .setHidden(state.selected.is_some() || self.inbox_open.get());
        let connected = state.host.is_some() && state.online;
        self.welcome_actions[0].setHidden(connected);
        self.welcome_actions[1].setHidden(connected);
        self.welcome_actions[2].setHidden(!connected);
        self.explanation
            .setStringValue(&NSString::from_str(if connected {
                "Choose a project and an agent to begin."
            } else {
                "Open a project or connect to the Mac or PC running your agents."
            }));
        self.notice_bar.setHidden(state.notice.is_empty());
        self.message
            .setStringValue(&NSString::from_str(&state.notice));
        self.retry.setHidden(!state.retry || state.busy);
        self.reconnect
            .setHidden(state.online || state.index.is_none());
        self.window
            .setTitle(&NSString::from_str(if self.inbox_open.get() {
                "Needs You"
            } else {
                state
                    .selected
                    .as_ref()
                    .map_or("Agent Chat", |s| s.title.as_str())
            }));
        let chat = self.chat.borrow();
        self.window
            .setSubtitle(&NSString::from_str(if self.inbox_open.get() {
                ""
            } else if state.selected.is_some() {
                &chat.subtitle
            } else {
                state.host.as_ref().map_or("", |h| h.name.as_str())
            }));
        if let Some(toolbar) = self.window.toolbar() {
            for item in toolbar.items().iter() {
                match item.itemIdentifier().to_string().as_str() {
                    "AgentChatActions" => {
                        if item.view().is_none() {
                            item.setView(Some(chat.actions_control()));
                        }
                        item.setHidden(state.selected.is_none() || self.inbox_open.get());
                    }
                    "AgentChatInspector" => {
                        item.setHidden(state.selected.is_none() || self.inbox_open.get())
                    }
                    _ => {}
                }
            }
        }
        if state.selected.is_none() {
            self.presentation.set(Presentation::Closed);
            self.inspector.setCollapsed(true);
            if self.popover.isShown() {
                self.popover.close();
            }
        }
        chat.adjust_measure(chat.view.bounds().size.width);
    }
    pub(super) fn schedule_layout(&self) {
        if !self.resize_queued.replace(true) {
            dispatch2::DispatchQueue::main().exec_async(|| {
                with_shell(|s| {
                    s.resize_queued.set(false);
                    s.layout_changed();
                })
            });
        }
    }
    pub(super) fn prepare_row_menu(&self, menu: &NSMenu) {
        menu.removeAllItems();
        if self.state.borrow().online
            && let Some((id, title, pinned, archived)) = self.sidebar.context_row()
        {
            self.chat
                .borrow()
                .row_menu(menu, &self.sidebar.view, &id, &title, pinned, archived);
        }
    }
    pub(super) fn layout_changed(&self) {
        let width = self.split.splitView().bounds().size.width;
        let compact = width > 0. && width < 800.;
        if self.compact_sidebar.replace(compact) != compact
            && let Some(item) = self.split.splitViewItems().firstObject()
        {
            if compact && !item.isCollapsed() {
                self.collapsed_for_width.set(true);
                item.setCollapsed(true);
            } else if !compact && self.collapsed_for_width.replace(false) {
                item.setCollapsed(false);
            }
        }
        self.chat
            .borrow()
            .adjust_measure(self.chat.borrow().view.bounds().size.width);
        if matches!(
            (self.presentation.get(), self.can_dock()),
            (Presentation::Docked, false) | (Presentation::Popover, true)
        ) {
            self.present_inspector();
        }
    }
    fn can_dock(&self) -> bool {
        let width = self.split.splitView().bounds().size.width;
        let sidebar = self
            .split
            .splitViewItems()
            .firstObject()
            .map_or(0., |item| {
                if item.isCollapsed() {
                    0.
                } else {
                    self.sidebar.view.frame().size.width + self.split.splitView().dividerThickness()
                }
            });
        width - sidebar - self.split.splitView().dividerThickness() - INSPECTOR_WIDTH
            >= INSPECTOR_MIN_CONVERSATION
    }
    pub(super) fn toggle_inspector(&self) {
        if self.state.borrow().selected.is_none()
            || (self.inbox_open.get() && self.presentation.get() == Presentation::Closed)
        {
            return;
        }
        if self.presentation.get() != Presentation::Closed {
            let anchor = self.chat.borrow().reading_anchor();
            self.presentation.set(Presentation::Closed);
            self.popover.close();
            self.inspector.setCollapsed(true);
            self.restore_after_layout(anchor);
            if let Some(view) = self.return_focus.take().and_then(|v| v.load()) {
                self.window.makeFirstResponder(Some(&view));
            }
        } else {
            self.return_focus.replace(
                self.window
                    .firstResponder()
                    .as_ref()
                    .map(Weak::from_retained),
            );
            self.present_inspector();
        }
    }
    pub(super) fn popover_will_close(&self) {
        if self.presentation.get() == Presentation::Popover {
            self.presentation.set(Presentation::Closed);
            self.return_focus.take();
        }
    }
    pub(super) fn inspector_has_focus(&self) -> bool {
        if self.presentation.get() == Presentation::Closed {
            return false;
        }
        let chat = self.chat.borrow();
        let panel = chat.inspector_view();
        let window = panel.window();
        window.is_some_and(|w| {
            w.isKeyWindow()
                && w.firstResponder()
                    .and_then(|r| r.downcast::<NSView>().ok())
                    .is_some_and(|v| v.isDescendantOf(panel))
        })
    }
    fn restore_after_layout(&self, anchor: Option<(usize, f64)>) {
        self.split.view().layoutSubtreeIfNeeded();
        let chat = self.chat.borrow();
        chat.adjust_measure(chat.view.bounds().size.width);
        chat.view.layoutSubtreeIfNeeded();
        chat.restore_reading_anchor(anchor);
    }
    fn present_inspector(&self) {
        if let Some(chat) = self.state.borrow().selected.as_ref() {
            let _ = self.tx.send(Intent::InspectWorker(chat.id.clone()));
        }
        let chat = self.chat.borrow();
        let anchor = chat.reading_anchor();
        let panel = chat.inspector_view();
        if self.can_dock() {
            self.presentation.set(Presentation::Docked);
            self.popover.close();
            panel.removeFromSuperview();
            pin(
                panel,
                &self.inspector.viewController(self.window.mtm()).view(),
            );
            self.inspector.setCollapsed(false);
        } else {
            self.inspector.setCollapsed(true);
            if let Some(host) = self.popover.contentViewController()
                && self.window.isVisible()
            {
                self.presentation.set(Presentation::Popover);
                panel.removeFromSuperview();
                pin(panel, &host.view());
                self.popover.setAnimates(
                    !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion(),
                );
                if let Some(item) = self
                    .window
                    .toolbar()
                    .filter(|bar| bar.isVisible())
                    .and_then(|bar| bar.visibleItems())
                    .and_then(|items| {
                        items
                            .iter()
                            .find(|i| i.itemIdentifier().to_string() == "AgentChatInspector")
                    })
                {
                    self.popover.showRelativeToToolbarItem(&item);
                } else {
                    let bounds = chat.view.bounds();
                    let point = objc2_foundation::NSPoint::new(
                        bounds.size.width - 20.,
                        if chat.view.isFlipped() {
                            2.
                        } else {
                            bounds.size.height - 2.
                        },
                    );
                    self.popover.showRelativeToRect_ofView_preferredEdge(
                        objc2_foundation::NSRect::new(point, NSSize::new(1., 1.)),
                        &chat.view,
                        objc2_foundation::NSRectEdge::MinY,
                    );
                }
            }
        }
        drop(chat);
        self.restore_after_layout(anchor);
    }
    fn open_activity(&self, sequence: u64) {
        use agent_chat_protocol::ActivityKind;
        let needs_inspector = {
            let state = self.state.borrow();
            state
                .state
                .activity_sequences
                .iter()
                .position(|s| *s == sequence)
                .and_then(|i| state.state.activity.get(i))
                .is_some_and(|i| {
                    !i.patches.is_empty()
                        || i.turn_patch.is_some()
                        || matches!(
                            i.kind,
                            ActivityKind::Agent | ActivityKind::Plan | ActivityKind::Command
                        )
                })
        };
        if needs_inspector {
            self.chat.borrow().inspect_sequence(sequence);
            if self.presentation.get() == Presentation::Closed {
                self.toggle_inspector();
            }
        } else {
            self.chat.borrow_mut().toggle_disclosure(sequence);
            self.render();
        }
    }
    fn can_open_sheet(&self) -> bool {
        !self.state.borrow().busy && self.window.attachedSheet().is_none()
    }
    pub(super) fn new_chat(&self) {
        if self.can_open_sheet() {
            forms::new_chat(
                self.window.mtm(),
                &self.window,
                &self.state.borrow(),
                sender(),
            );
        }
    }
    pub(super) fn hosts(&self) {
        if self.can_open_sheet() {
            forms::hosts(
                self.window.mtm(),
                &self.window,
                &self.state.borrow(),
                sender(),
            );
        }
    }
    pub(super) fn pair(&self) {
        if self.can_open_sheet() {
            forms::pair(self.window.mtm(), &self.window, sender());
        }
    }
    pub(super) fn open_project(&self) {
        if self.can_open_sheet() {
            forms::open_project(self.window.mtm(), &self.window, sender());
        }
    }
    pub(super) fn focus_sidebar(&self) {
        self.inbox_open.set(false);
        self.render();
        if let Some(item) = self.split.splitViewItems().firstObject() {
            item.setCollapsed(false);
        }
        self.sidebar.focus(&self.window);
    }
    pub(super) fn focus_search(&self) {
        if let Some(item) = self.split.splitViewItems().firstObject() {
            item.setCollapsed(false);
        }
        self.sidebar.focus_search(&self.window);
    }
    pub(super) fn search_history(&self) {
        self.dispatch(self.sidebar.history_request());
    }
    pub(super) fn open_result(&self, id: agent_chat_protocol::ChatId, seq: u64) {
        if self.state.borrow().busy {
            return;
        }
        self.inbox_open.set(false);
        self.pending_reveal
            .replace((seq != 0).then(|| (id.clone(), seq)));
        self.dispatch(Intent::Select(id));
    }
    pub(super) fn mark_read(&self) {
        if !self.window.isKeyWindow() || self.inbox_open.get() {
            return;
        }
        let selected = {
            let s = self.state.borrow();
            s.selected.as_ref().map(|c| (c.id.clone(), s.sequence))
        };
        if let Some((id, seq)) = selected
            && seq != 0
            && self.last_read.borrow().as_ref() != Some(&(id.clone(), seq))
        {
            self.last_read.replace(Some((id.clone(), seq)));
            self.state
                .borrow_mut()
                .dispatch(&self.tx, Intent::Read(id, seq));
        }
    }
    pub(super) fn show_inbox(&self, open: bool) {
        if self.window.attachedSheet().is_some() {
            return;
        }
        let was_open = self.inbox_open.replace(open);
        if open {
            if self.presentation.get() != Presentation::Closed {
                self.toggle_inspector();
            }
            if !was_open {
                self.inbox_focus.replace(
                    self.window
                        .firstResponder()
                        .as_ref()
                        .map(Weak::from_retained),
                );
            }
            self.dispatch(Intent::RefreshAttention);
            self.inbox.focus(&self.window);
        } else {
            self.render();
            if let Some(responder) = self.inbox_focus.take().and_then(|r| r.load()) {
                self.window.makeFirstResponder(Some(&responder));
            }
        }
    }
    pub(super) fn inbox_selection(&self) {
        self.inbox.selection();
    }
    pub(super) fn open_inbox_row(&self) {
        if let Some(intent) = self.inbox.intent() {
            self.dispatch(intent);
        }
    }
    pub(super) fn find(&self, sender: &NSMenuItem) {
        if self.state.borrow().selected.is_some() {
            self.chat.borrow().find(sender);
        }
    }
}
