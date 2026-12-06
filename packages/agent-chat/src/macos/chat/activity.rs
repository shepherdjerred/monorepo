use super::super::controls::{bind, column, inset, label, menu_action, row};
use super::{SendIntent, Target, fill_width, identify, options, text_area};
use agent_chat_protocol::{Action, ActivityItem, ActivityKind, ControlAction};
use objc2::{MainThreadMarker, MainThreadOnly, rc::Retained};
use objc2_app_kit::*;
use objc2_foundation::NSString;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

/// The inspector keeps the selected item by provider identity as streamed updates arrive.
pub(super) struct Inspector {
    pub(super) view: Retained<NSStackView>,
    pub(super) tabs: Retained<NSSegmentedControl>,
    picker: Retained<NSPopUpButton>,
    detail: Retained<NSTextView>,
    changes: Retained<NSButton>,
    files: Retained<NSPopUpButton>,
    patches: RefCell<Vec<agent_chat_protocol::FilePatch>>,
    turn_patches: RefCell<std::collections::BTreeMap<String, String>>,
    showing_changes: Cell<bool>,
    status: Retained<NSTextField>,
    actions: Retained<NSPopUpButton>,
    jump: Retained<NSButton>,
    jump_to: RefCell<Rc<dyn Fn(u64)>>,
    runtime: Retained<NSStackView>,
    runtime_status: Retained<NSTextField>,
    upgrade: Retained<NSButton>,
    upgrade_target: RefCell<Option<(agent_chat_protocol::ChatId, String)>>,
    items: RefCell<Vec<(u64, ActivityItem)>>,
    shown: RefCell<Vec<usize>>,
    selected: RefCell<Option<String>>,
    selected_sequence: Cell<u64>,
    target: Rc<RefCell<Target>>,
    send: SendIntent,
}

impl Inspector {
    pub(super) fn new(
        mtm: MainThreadMarker,
        target: Rc<RefCell<Target>>,
        send: SendIntent,
        jump_to: Rc<dyn Fn(u64)>,
    ) -> Rc<Self> {
        let tabs = NSSegmentedControl::new(mtm);
        tabs.setSegmentCount(3);
        for (i, name) in ["Activity", "Agents", "Plan"].iter().enumerate() {
            tabs.setLabel_forSegment(&NSString::from_str(name), i as isize);
        }
        tabs.setSelectedSegment(0);
        tabs.setControlSize(NSControlSize::Small);
        identify(&tabs, "chat.sections", "Inspector sections");
        let view = column(mtm, 12.);
        identify(&view, "chat.inspector", "Conversation inspector");
        inset(&view, 12.);
        fill_width(&view, &tabs, 12.);
        let picker = NSPopUpButton::new(mtm);
        identify(&picker, "chat.activity.items", "Activity items");
        fill_width(&view, &picker, 12.);
        let tools = row(mtm, 6.);
        let actions = options::menu(mtm, "Actions", "chat.activity.actions");
        let jump = super::super::controls::button(mtm, "Show in Conversation", || {});
        jump.setControlSize(NSControlSize::Small);
        identify(&jump, "chat.activity.jump", "Show in Conversation");
        let status = label(mtm, "");
        status.setTextColor(Some(&NSColor::secondaryLabelColor()));
        status.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        fill_width(&view, &status, 12.);
        let changes = super::super::controls::button(mtm, "Show Changes", || {});
        identify(&changes, "chat.activity.changes", "Show changes");
        changes.setControlSize(NSControlSize::Small);
        changes.setHidden(true);
        view.addArrangedSubview(&changes);
        let files = NSPopUpButton::new(mtm);
        files.setControlSize(NSControlSize::Small);
        identify(&files, "chat.changes.files", "Changed file");
        files.setHidden(true);
        fill_width(&view, &files, 12.);
        let (scroll, detail) = text_area(mtm, None);
        scroll.setDrawsBackground(false);
        detail.setDrawsBackground(false);
        detail.setTextContainerInset(objc2_foundation::NSSize::new(0., 4.));
        identify(&detail, "chat.activity.detail", "Activity details");
        fill_width(&view, &scroll, 12.);
        tools.addArrangedSubview(&jump);
        tools.addArrangedSubview(&actions);
        view.addArrangedSubview(&tools);
        let runtime = column(mtm, 5.);
        let runtime_status = NSTextField::wrappingLabelWithString(&NSString::from_str(""), mtm);
        runtime_status.setFont(Some(&NSFont::systemFontOfSize(
            NSFont::smallSystemFontSize(),
        )));
        runtime_status.setTextColor(Some(&NSColor::secondaryLabelColor()));
        identify(&runtime_status, "chat.worker.status", "Conversation worker");
        fill_width(&runtime, &runtime_status, 0.);
        let upgrade = super::super::controls::button(mtm, "Upgrade Worker", || {});
        identify(&upgrade, "chat.worker.upgrade", "Upgrade Worker");
        runtime.addArrangedSubview(&upgrade);
        fill_width(&view, &runtime, 12.);
        runtime.setHidden(true);
        let inspector = Rc::new(Self {
            view,
            tabs,
            picker,
            detail,
            changes,
            files,
            patches: Default::default(),
            turn_patches: Default::default(),
            showing_changes: Cell::new(false),
            status,
            actions,
            jump,
            jump_to: RefCell::new(jump_to),
            runtime,
            runtime_status,
            upgrade,
            upgrade_target: Default::default(),
            items: Default::default(),
            shown: Default::default(),
            selected: Default::default(),
            selected_sequence: Cell::new(0),
            target,
            send,
        });
        let weak = Rc::downgrade(&inspector);
        bind(mtm, &inspector.changes, move || {
            if let Some(i) = weak.upgrade() {
                i.showing_changes.set(!i.showing_changes.get());
                i.select();
            }
        });
        let weak = Rc::downgrade(&inspector);
        bind(mtm, &inspector.files, move || {
            if let Some(i) = weak.upgrade() {
                i.show_patch();
            }
        });
        let weak = Rc::downgrade(&inspector);
        bind(mtm, &inspector.upgrade, move || {
            if let Some(i) = weak.upgrade() {
                let target = i.upgrade_target.borrow().clone();
                if let Some((chat, expected_build)) = target {
                    (i.send)(agent_chat_client::Intent::UpgradeWorker(
                        chat,
                        agent_chat_protocol::UpgradeWorker { expected_build },
                    ));
                }
            }
        });
        let weak = Rc::downgrade(&inspector);
        bind(mtm, &inspector.tabs, move || {
            if let Some(i) = weak.upgrade() {
                i.filter();
            }
        });
        let weak = Rc::downgrade(&inspector);
        bind(mtm, &inspector.picker, move || {
            if let Some(i) = weak.upgrade() {
                i.select();
            }
        });
        let weak = Rc::downgrade(&inspector);
        bind(mtm, &inspector.jump, move || {
            if let Some(i) = weak.upgrade() {
                let seq = i.selected_sequence.get();
                (i.jump_to.borrow())(seq);
            }
        });
        inspector
    }
    pub(super) fn update_worker(&self, state: &agent_chat_client::ClientState) {
        self.upgrade_target.take();
        let Some(worker) = state
            .worker
            .as_ref()
            .filter(|w| state.selected.as_ref().is_some_and(|c| c.id == w.chat_id))
        else {
            self.runtime.setHidden(state.worker_error.is_none());
            self.upgrade.setHidden(true);
            self.runtime_status.setToolTip(None);
            self.runtime_status.setAccessibilityHelp(None);
            if let Some(error) = &state.worker_error {
                self.runtime_status
                    .setStringValue(&NSString::from_str(&format!(
                        "Worker status unavailable\n{error}"
                    )));
            }
            return;
        };
        self.runtime.setHidden(false);
        let connection = if !state.online {
            "Coordinator disconnected"
        } else if worker.running {
            "Worker connected"
        } else if worker.worker_build.is_none() {
            "No worker assigned"
        } else {
            "Worker unavailable"
        };
        // Installed releases normally use a SHA-256 content identifier. Keep complete
        // identifiers available in the tooltip and VoiceOver while the sidebar stays narrow.
        let mut builds = vec![("Coordinator", worker.coordinator_build.as_str())];
        if let Some(build) = &worker.worker_build {
            builds.push(("Worker", build.as_str()));
        }
        if worker.upgrade_available {
            builds.push(("Available", worker.available_build.as_str()));
        }
        let mut detail = connection.to_owned();
        let mut full = connection.to_owned();
        for (label, id) in builds {
            let short = if id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
                &id[..12]
            } else {
                id
            };
            detail.push_str(&format!("\n{label} {short}"));
            full.push_str(&format!("\n{label} {id}"));
        }
        let full = NSString::from_str(&full);
        self.runtime_status.setToolTip(Some(&full));
        self.runtime_status.setAccessibilityHelp(Some(&full));
        self.runtime_status
            .setStringValue(&NSString::from_str(&detail));
        self.upgrade.setHidden(!worker.upgrade_available);
        let enabled = worker.upgrade_available
            && worker.can_upgrade
            && state.online
            && !state.busy
            && !state.retry
            && matches!(state.state.status, agent_chat_protocol::TurnStatus::Idle)
            && state.state.pending.is_none()
            && state.state.queue.is_empty();
        self.upgrade
            .setEnabled(enabled && worker.worker_build.is_some());
        self.upgrade
            .setToolTip(Some(&NSString::from_str(if enabled {
                "Move this idle conversation to the available worker build."
            } else {
                "An upgrade requires an idle, resumable worker with no outstanding work."
            })));
        if enabled && let Some(build) = &worker.worker_build {
            self.upgrade_target
                .replace(Some((worker.chat_id.clone(), build.clone())));
        }
    }
    pub(super) fn on_jump(&self, callback: Rc<dyn Fn(u64)>) {
        self.jump_to.replace(callback);
    }
    pub(super) fn reveal(&self, sequence: u64) {
        let selected = self
            .items
            .borrow()
            .iter()
            .find(|(seq, _)| *seq == sequence)
            .map(|(_, item)| {
                (
                    item.id.clone(),
                    match item.kind {
                        ActivityKind::Agent | ActivityKind::Command => 1,
                        ActivityKind::Plan => 2,
                        _ => 0,
                    },
                )
            });
        if let Some((id, tab)) = selected {
            self.selected.replace(Some(id));
            self.showing_changes.set(true);
            self.tabs.setSelectedSegment(tab);
            self.filter();
        }
    }
    pub(super) fn update(
        &self,
        items: &[ActivityItem],
        positions: &[u64],
        turns: &std::collections::BTreeMap<String, String>,
        reset: bool,
    ) {
        if reset {
            self.selected.replace(None);
            self.showing_changes.set(false);
            self.tabs.setSelectedSegment(0);
        }
        if !reset
            && self.items.borrow().iter().map(|(_, i)| i).eq(items.iter())
            && *self.turn_patches.borrow() == *turns
        {
            return;
        }
        self.turn_patches.borrow_mut().clone_from(turns);
        self.items.replace(
            positions
                .iter()
                .copied()
                .zip(items.iter().cloned())
                .collect(),
        );
        self.filter();
    }
    fn filter(&self) {
        let tab = self.tabs.selectedSegment();
        let items = self.items.borrow();
        let prior = self.selected.borrow().clone();
        let mut rows: Vec<usize> = (0..items.len())
            .filter(|i| match tab {
                1 => matches!(
                    items[*i].1.kind,
                    ActivityKind::Agent | ActivityKind::Command
                ),
                2 => items[*i].1.kind == ActivityKind::Plan,
                _ => true,
            })
            .collect();
        if tab == 1 {
            // Parent histories arrive before or after child histories; include each item once.
            fn lineage(i: usize, items: &[(u64, ActivityItem)]) -> Vec<usize> {
                let mut path = vec![i];
                let mut parent = items[i].1.parent_id.as_ref();
                while let Some(index) =
                    parent.and_then(|id| items.iter().position(|(_, i)| &i.id == id))
                {
                    if path.contains(&index) {
                        break;
                    }
                    path.push(index);
                    parent = items[index].1.parent_id.as_ref();
                }
                path.reverse();
                path
            }
            rows.sort_by_cached_key(|i| lineage(*i, &items));
        }
        let mtm = self.view.mtm();
        let list = NSMenu::new(mtm);
        list.setAutoenablesItems(false);
        for &index in &rows {
            let item = &items[index].1;
            let entry = NSMenuItem::new(mtm);
            entry.setTitle(&NSString::from_str(&item.title));
            if item.parent_id.is_some() {
                entry.setIndentationLevel(1);
            }
            list.addItem(&entry);
        }
        let selection = rows
            .iter()
            .position(|i| Some(&items[*i].1.id) == prior.as_ref())
            .unwrap_or(0);
        self.picker.setMenu(Some(&list));
        if !rows.is_empty() {
            self.picker.selectItemAtIndex(selection as isize);
        }
        self.shown.replace(rows);
        drop(items);
        self.select();
    }
    fn select(&self) {
        let items = self.items.borrow();
        let shown = self.shown.borrow();
        let entry = usize::try_from(self.picker.indexOfSelectedItem())
            .ok()
            .and_then(|i| shown.get(i))
            .and_then(|i| items.get(*i));
        let Some((seq, item)) = entry else {
            self.changes.setHidden(true);
            self.files.setHidden(true);
            self.picker.setHidden(true);
            self.jump.setHidden(true);
            self.actions.setHidden(true);
            self.detail.setString(&NSString::from_str(""));
            self.status
                .setStringValue(&NSString::from_str(match self.tabs.selectedSegment() {
                    1 => "No agents or background tasks in this chat.",
                    2 => "This agent has not shared a plan.",
                    _ => "No activity in this chat yet.",
                }));
            return;
        };
        self.picker.setHidden(false);
        self.jump.setHidden(false);
        let previous = self.selected.replace(Some(item.id.clone()));
        if previous.as_deref() != Some(&item.id) {
            self.showing_changes.set(false);
        }
        let mut patches = item.patches.clone();
        if item.turn_patch.is_some()
            && let Some(diff) = item
                .turn_id
                .as_ref()
                .and_then(|id| self.turn_patches.borrow().get(id).cloned())
        {
            patches.extend(super::patches::split(&diff));
        }
        self.changes.setHidden(patches.is_empty());
        self.changes
            .setTitle(&NSString::from_str(&if self.showing_changes.get() {
                "Hide Changes".into()
            } else {
                format!("Show Changes ({})", patches.len())
            }));
        let showing = self.showing_changes.get() && !patches.is_empty();
        self.files.setHidden(!showing);
        if *self.patches.borrow() != patches {
            let prior = self.files.titleOfSelectedItem();
            self.files.removeAllItems();
            let menu = NSMenu::new(self.view.mtm());
            for file in &patches {
                let entry = NSMenuItem::new(self.view.mtm());
                entry.setTitle(&NSString::from_str(&file.path));
                menu.addItem(&entry);
            }
            self.files.setMenu(Some(&menu));
            if let Some(title) = prior
                && self.files.indexOfItemWithTitle(&title) >= 0
            {
                self.files.selectItemWithTitle(&title);
            } else if !patches.is_empty() {
                self.files.selectItemAtIndex(0);
            }
            self.patches.replace(patches);
        }
        self.selected_sequence.set(*seq);
        let kind = match item.kind {
            ActivityKind::Tool => "Tool",
            ActivityKind::Agent => "Agent",
            ActivityKind::Command => "Command",
            ActivityKind::Mcp => "MCP",
            ActivityKind::Plan => "Plan",
            ActivityKind::Thought => "Reasoning summary",
            ActivityKind::Compaction => "Compaction",
        };
        let parent = item
            .parent_id
            .as_ref()
            .and_then(|p| items.iter().find(|(_, i)| &i.id == p))
            .map(|(_, i)| format!(" · {}", i.title))
            .unwrap_or_default();
        self.status.setStringValue(&NSString::from_str(&format!(
            "{kind} · {}{parent}",
            item.status
        )));
        if !showing {
            let body = NSString::from_str(&item.body);
            if self.detail.string() != body {
                let selection = self.detail.selectedRange();
                self.detail.setString(&body);
                if previous.as_ref() == Some(&item.id)
                    && selection.location.saturating_add(selection.length) <= body.length()
                {
                    self.detail.setSelectedRange(selection);
                }
            }
            if matches!(
                item.kind,
                ActivityKind::Command | ActivityKind::Tool | ActivityKind::Mcp
            ) {
                self.detail
                    .setFont(Some(&NSFont::monospacedSystemFontOfSize_weight(12., 0.)));
            } else {
                self.detail
                    .setFont(Some(&NSFont::systemFontOfSize(NSFont::systemFontSize())));
            }
        }
        let mtm = self.view.mtm();
        if showing {
            let scope = if item.turn_patch.is_some() {
                "Turn changes"
            } else {
                "Tool changes"
            };
            let count = self.patches.borrow().len();
            self.status.setStringValue(&NSString::from_str(&format!(
                "{scope} · {count} {}",
                if count == 1 { "file" } else { "files" }
            )));
            self.show_patch();
        }
        let menu = options::begin(mtm, &self.actions, "Actions");
        self.actions.setHidden(item.actions.is_empty());
        for op in &item.actions {
            menu_action(
                mtm,
                &menu,
                op,
                options::command(
                    &self.target,
                    &self.send,
                    Action::Control {
                        control: ControlAction::Task {
                            id: item.id.clone(),
                            operation: op.clone(),
                        },
                    },
                ),
            );
        }
    }
    fn show_patch(&self) {
        if let Some(patch) = usize::try_from(self.files.indexOfSelectedItem())
            .ok()
            .and_then(|i| self.patches.borrow().get(i).cloned())
        {
            let text = NSString::from_str(&patch.patch);
            if self.detail.string() != text {
                self.detail.setString(&text);
            }
            self.detail
                .setFont(Some(&NSFont::monospacedSystemFontOfSize_weight(12., 0.)));
        }
    }
}
