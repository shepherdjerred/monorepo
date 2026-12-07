//! AppKit source list data source and row selection.
use super::{
    controls::{bind, button, label, menu_action},
    with_shell,
};
use agent_chat_client::{ClientState, Intent};
use agent_chat_protocol::{ChatId, ChatSummary, TurnStatus};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::ProtocolObject,
};
use objc2_app_kit::*;
use objc2_foundation::{NSIndexSet, NSNotification, NSObject, NSObjectProtocol, NSString};
use std::cell::{Cell, RefCell};

#[derive(Clone, PartialEq, Eq)]
struct Entry {
    id: ChatId,
    title: String,
    subtitle: String,
    pinned: bool,
    archived: bool,
    unread: bool,
    attention: bool,
    reveal: u64,
}

#[derive(Default)]
struct Rows {
    entries: RefCell<Vec<Entry>>,
    synchronizing: Cell<bool>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AgentChatSidebarDataSource"]
    #[ivars = Rows]
    struct DataSource;
    // SAFETY: inherits NSObject and implements the documented AppKit delegate signatures.
    unsafe impl NSObjectProtocol for DataSource {}
    // SAFETY: only optional editing delegate methods apply, and none are implemented.
    unsafe impl NSControlTextEditingDelegate for DataSource {}
    // SAFETY: AppKit requests the menu on its main thread immediately before display.
    unsafe impl NSMenuDelegate for DataSource {
        #[unsafe(method(menuNeedsUpdate:))]
        fn context(&self, menu: &NSMenu) {
            with_shell(|s| s.prepare_row_menu(menu));
        }
    }
    // SAFETY: row count is read on the main thread from the same list as the view delegate.
    unsafe impl NSTableViewDataSource for DataSource {
        #[unsafe(method(numberOfRowsInTableView:))]
        fn count(&self, _table: &NSTableView) -> isize {
            self.ivars().entries.borrow().len() as isize
        }
    }
    // SAFETY: the selector signatures match NSTableViewDelegate and all UI work stays on the main thread.
    unsafe impl NSTableViewDelegate for DataSource {
        #[unsafe(method_id(tableView:viewForTableColumn:row:))]
        fn cell(
            &self,
            _table: &NSTableView,
            _column: Option<&NSTableColumn>,
            row: isize,
        ) -> Option<Retained<NSView>> {
            self.cell_for_row(row)
        }
        #[unsafe(method(tableViewSelectionDidChange:))]
        fn selected(&self, note: &NSNotification) {
            if self.ivars().synchronizing.get() {
                return;
            }
            let Some(object) = note.object() else { return };
            let Some(table) = object.downcast_ref::<NSTableView>() else {
                return;
            };
            let Ok(row) = usize::try_from(table.selectedRow()) else {
                return;
            };
            let entry = self
                .ivars()
                .entries
                .borrow()
                .get(row)
                .map(|e| (e.id.clone(), e.reveal));
            if let Some((id, seq)) = entry {
                with_shell(|s| s.open_result(id, seq));
            }
        }
    }
);

impl DataSource {
    fn cell_for_row(&self, row: isize) -> Option<Retained<NSView>> {
        let entries = self.ivars().entries.borrow();
        let entry = entries.get(usize::try_from(row).ok()?)?;
        let mtm = self.mtm();
        let cell = NSTableCellView::new(mtm);
        let name = label(mtm, &entry.title);
        let info = label(mtm, &entry.subtitle);
        let indicators = super::controls::row(mtm, 4.);
        indicators.setTranslatesAutoresizingMaskIntoConstraints(false);
        cell.addSubview(&indicators);
        indicators
            .trailingAnchor()
            .constraintEqualToAnchor_constant(&cell.trailingAnchor(), -8.)
            .setActive(true);
        indicators
            .centerYAnchor()
            .constraintEqualToAnchor(&cell.centerYAnchor())
            .setActive(true);
        let mut accessibility = vec![entry.title.as_str(), entry.subtitle.as_str()];
        for (show, symbol, description, size) in [
            (entry.attention, "exclamationmark.bubble", "Needs you", 14.),
            (entry.pinned, "pin.fill", "Pinned", 10.),
            (entry.unread, "circle.fill", "Unread", 7.),
        ] {
            if !show {
                continue;
            }
            if let Some(image) = NSImage::imageWithSystemSymbolName_accessibilityDescription(
                &NSString::from_str(symbol),
                Some(&NSString::from_str(description)),
            ) {
                let icon = NSImageView::imageViewWithImage(&image, mtm);
                icon.setContentTintColor(Some(&NSColor::secondaryLabelColor()));
                icon.widthAnchor()
                    .constraintEqualToConstant(size)
                    .setActive(true);
                icon.heightAnchor()
                    .constraintEqualToConstant(size)
                    .setActive(true);
                indicators.addArrangedSubview(&icon);
            }
            accessibility.push(description);
        }
        cell.setAccessibilityLabel(Some(&NSString::from_str(&accessibility.join(", "))));
        if entry.unread {
            name.setFont(Some(
                &NSFont::boldSystemFontOfSize(NSFont::systemFontSize()),
            ));
        }
        info.setTextColor(Some(&NSColor::secondaryLabelColor()));
        info.setFont(Some(&NSFont::systemFontOfSize(
            NSFont::smallSystemFontSize(),
        )));
        for field in [&name, &info] {
            field.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
            field.setTranslatesAutoresizingMaskIntoConstraints(false);
            cell.addSubview(field);
            field
                .leadingAnchor()
                .constraintEqualToAnchor_constant(&cell.leadingAnchor(), 6.)
                .setActive(true);
            field
                .trailingAnchor()
                .constraintEqualToAnchor_constant(&indicators.leadingAnchor(), -4.)
                .setActive(true);
        }
        name.bottomAnchor()
            .constraintEqualToAnchor(&cell.centerYAnchor())
            .setActive(true);
        info.topAnchor()
            .constraintEqualToAnchor_constant(&cell.centerYAnchor(), 1.)
            .setActive(true);
        // SAFETY: the cell retains this text field as an installed subview.
        unsafe { cell.setTextField(Some(&name)) };
        Some(Retained::into_super(cell))
    }
}

pub(super) struct Sidebar {
    pub(super) view: Retained<NSView>,
    table: Retained<NSTableView>,
    data: Retained<DataSource>,
    heading: Retained<NSTextField>,
    inbox: Retained<NSButton>,
    search: Retained<NSSearchField>,
    scope: Retained<NSPopUpButton>,
    filters: std::rc::Rc<RefCell<agent_chat_client::HistoryQuery>>,
    filter_names: RefCell<Vec<(String, String, bool)>>,
    more: Retained<NSButton>,
    empty: Retained<NSTextField>,
}

impl Sidebar {
    pub(super) fn new(mtm: MainThreadMarker) -> Self {
        let view = NSView::new(mtm);
        let heading = label(mtm, "Chats");
        let inbox = button(mtm, "Needs You", || with_shell(|s| s.show_inbox(true)));
        inbox.setBezelStyle(NSBezelStyle::AccessoryBarAction);
        inbox.setTranslatesAutoresizingMaskIntoConstraints(false);
        inbox.setAlignment(NSTextAlignment::Left);
        view.addSubview(&inbox);
        inbox
            .topAnchor()
            .constraintEqualToAnchor_constant(&view.safeAreaLayoutGuide().topAnchor(), 8.)
            .setActive(true);
        inbox
            .leadingAnchor()
            .constraintEqualToAnchor_constant(&view.leadingAnchor(), 12.)
            .setActive(true);
        heading.setFont(Some(&NSFont::boldSystemFontOfSize(
            NSFont::smallSystemFontSize(),
        )));
        heading.setTextColor(Some(&NSColor::secondaryLabelColor()));
        view.addSubview(&heading);
        heading.setTranslatesAutoresizingMaskIntoConstraints(false);
        heading
            .leadingAnchor()
            .constraintEqualToAnchor_constant(&view.leadingAnchor(), 17.)
            .setActive(true);
        heading
            .topAnchor()
            .constraintEqualToAnchor_constant(&inbox.bottomAnchor(), 10.)
            .setActive(true);
        let scope = NSPopUpButton::initWithFrame_pullsDown(
            NSPopUpButton::alloc(mtm),
            objc2_foundation::NSRect::ZERO,
            true,
        );
        scope.setControlSize(NSControlSize::Small);
        scope.setAccessibilityLabel(Some(&NSString::from_str("History filter")));
        scope.setTranslatesAutoresizingMaskIntoConstraints(false);
        view.addSubview(&scope);
        scope
            .trailingAnchor()
            .constraintEqualToAnchor_constant(&view.trailingAnchor(), -12.)
            .setActive(true);
        scope
            .centerYAnchor()
            .constraintEqualToAnchor(&heading.centerYAnchor())
            .setActive(true);
        heading
            .trailingAnchor()
            .constraintLessThanOrEqualToAnchor_constant(&scope.leadingAnchor(), -8.)
            .setActive(true);
        heading.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        let search = NSSearchField::new(mtm);
        search.setPlaceholderString(Some(&NSString::from_str("Search history")));
        search.setAccessibilityLabel(Some(&NSString::from_str("Search history")));
        search.setSendsSearchStringImmediately(false);
        search.setTranslatesAutoresizingMaskIntoConstraints(false);
        view.addSubview(&search);
        search
            .topAnchor()
            .constraintEqualToAnchor_constant(&scope.bottomAnchor(), 9.)
            .setActive(true);
        search
            .leadingAnchor()
            .constraintEqualToAnchor_constant(&view.leadingAnchor(), 12.)
            .setActive(true);
        search
            .trailingAnchor()
            .constraintEqualToAnchor_constant(&view.trailingAnchor(), -12.)
            .setActive(true);
        bind(mtm, &search, || with_shell(|shell| shell.search_history()));
        let more = button(mtm, "Show More", || {
            with_shell(|shell| shell.dispatch(Intent::MoreHistory))
        });
        more.setTranslatesAutoresizingMaskIntoConstraints(false);
        more.setControlSize(NSControlSize::Small);
        view.addSubview(&more);
        more.centerXAnchor()
            .constraintEqualToAnchor(&view.centerXAnchor())
            .setActive(true);
        more.bottomAnchor()
            .constraintEqualToAnchor_constant(&view.bottomAnchor(), -7.)
            .setActive(true);
        let scroll = NSScrollView::new(mtm);
        scroll.setHasVerticalScroller(true);
        scroll.setAutohidesScrollers(true);
        scroll.setDrawsBackground(false);
        scroll.setTranslatesAutoresizingMaskIntoConstraints(false);
        view.addSubview(&scroll);
        scroll
            .topAnchor()
            .constraintEqualToAnchor_constant(&search.bottomAnchor(), 8.)
            .setActive(true);
        scroll
            .leadingAnchor()
            .constraintEqualToAnchor(&view.leadingAnchor())
            .setActive(true);
        scroll
            .trailingAnchor()
            .constraintEqualToAnchor(&view.trailingAnchor())
            .setActive(true);
        scroll
            .bottomAnchor()
            .constraintEqualToAnchor_constant(&view.bottomAnchor(), -34.)
            .setActive(true);
        let table = NSTableView::new(mtm);
        table.setHeaderView(None);
        table.setStyle(NSTableViewStyle::SourceList);
        table.setAllowsEmptySelection(true);
        table.setRowHeight(43.);
        table.setAccessibilityLabel(Some(&NSString::from_str("Chats")));
        table.setAccessibilityIdentifier(Some(&NSString::from_str("sidebar.chats")));
        let column = NSTableColumn::initWithIdentifier(
            NSTableColumn::alloc(mtm),
            &NSString::from_str("threads"),
        );
        table.addTableColumn(&column);
        table.setColumnAutoresizingStyle(
            NSTableViewColumnAutoresizingStyle::UniformColumnAutoresizingStyle,
        );
        // SAFETY: the main-thread data source implements each protocol and is retained in Sidebar.
        let data: Retained<DataSource> = unsafe {
            let value = DataSource::alloc(mtm).set_ivars(Rows::default());
            let data: Retained<DataSource> = msg_send![super(value), init];
            table.setDataSource(Some(ProtocolObject::from_ref(&*data)));
            table.setDelegate(Some(ProtocolObject::from_ref(&*data)));
            let menu = NSMenu::new(mtm);
            menu.setAutoenablesItems(false);
            menu.setDelegate(Some(ProtocolObject::from_ref(&*data)));
            table.setMenu(Some(&menu));
            data
        };
        scroll.setDocumentView(Some(&table));
        let empty = label(mtm, "No chats yet");
        empty.setTextColor(Some(&NSColor::secondaryLabelColor()));
        empty.setTranslatesAutoresizingMaskIntoConstraints(false);
        view.addSubview(&empty);
        empty
            .leadingAnchor()
            .constraintEqualToAnchor(&heading.leadingAnchor())
            .setActive(true);
        empty
            .topAnchor()
            .constraintEqualToAnchor_constant(&search.bottomAnchor(), 14.)
            .setActive(true);
        Self {
            view,
            table,
            data,
            heading,
            inbox,
            search,
            scope,
            filters: Default::default(),
            filter_names: Default::default(),
            more,
            empty,
        }
    }

    pub(super) fn update(&self, state: &ClientState, inbox_open: bool) {
        let count = state
            .attention_hosts()
            .flat_map(|h| &h.entries)
            .filter(|r| r.needs_you())
            .count();
        self.inbox.setTitle(&NSString::from_str(&if count == 0 {
            "Needs You".into()
        } else {
            format!("Needs You ({count})")
        }));
        let heading = state.host.as_ref().map_or("Chats", |h| h.name.as_str());
        self.heading.setStringValue(&NSString::from_str(heading));
        let query = self.search.stringValue().to_string();
        self.more.setHidden(!state.history_more);
        self.update_filters(state);
        let filters = self.filters.borrow();
        let scope = if filters.archived {
            3
        } else if filters.pinned == Some(true) {
            1
        } else if filters.unread == Some(true) {
            2
        } else {
            0
        };
        let mut rows: Vec<(&ChatSummary, bool, bool, &str, i64, u64)> = state
            .history
            .iter()
            .filter(|e| {
                e.archived == (scope == 3) && (scope != 1 || e.pinned) && (scope != 2 || e.unread)
            })
            .map(|e| {
                (
                    &e.chat,
                    e.pinned,
                    e.unread,
                    e.snippet.as_str(),
                    e.updated_at,
                    e.sequence,
                )
            })
            .collect();
        if state.history.is_empty()
            && query.is_empty()
            && scope == 0
            && filters.project_id.is_none()
            && filters.provider_id.is_none()
            && filters.status.is_none()
        {
            rows.extend(
                state
                    .chats
                    .iter()
                    .map(|chat| (chat, false, false, "", 0, 0)),
            );
        }
        rows.sort_by_key(|(c, pinned, _, _, time, _)| {
            (
                !*pinned,
                match c.status {
                    TurnStatus::Waiting { .. } => 0,
                    TurnStatus::Running => 1,
                    _ => 2,
                },
                std::cmp::Reverse(*time),
            )
        });
        let entries: Vec<Entry> = rows
            .into_iter()
            .map(|(chat, pinned, unread, snippet, _, sequence)| {
                let agent = state
                    .host
                    .as_ref()
                    .and_then(|h| h.providers.iter().find(|p| p.id == chat.provider_id))
                    .map_or(chat.provider_id.as_str(), |p| p.name.as_str());
                let live = state.chat_attention(&chat.id);
                let status = live.map_or_else(
                    || {
                        match chat.status {
                            TurnStatus::Idle => "Ready",
                            TurnStatus::Running => "Working",
                            TurnStatus::Waiting { .. } => "Waiting for you",
                            TurnStatus::Interrupted { .. } | TurnStatus::Unconfirmed { .. } => {
                                "Needs recovery"
                            }
                        }
                        .to_owned()
                    },
                    |r| agent_chat_client::work_label(r.state, r.children, r.commands),
                );
                Entry {
                    id: chat.id.clone(),
                    reveal: if query.is_empty() { 0 } else { sequence },
                    title: chat.title.clone(),
                    unread,
                    pinned,
                    archived: filters.archived,
                    attention: live.map_or(
                        matches!(
                            chat.status,
                            TurnStatus::Waiting { .. }
                                | TurnStatus::Interrupted { .. }
                                | TurnStatus::Unconfirmed { .. }
                        ),
                        |r| r.needs_you(),
                    ),
                    subtitle: if !query.is_empty() && !snippet.is_empty() {
                        snippet.replace('\n', " ")
                    } else if matches!(chat.status, TurnStatus::Idle) && live.is_none() {
                        agent.to_owned()
                    } else {
                        format!("{status} · {agent}")
                    },
                }
            })
            .collect();
        let selected = entries.iter().position(|entry| {
            !inbox_open && state.selected.as_ref().is_some_and(|s| entry.id == s.id)
        });
        let data = self.data.ivars();
        data.synchronizing.set(true);
        self.empty
            .setStringValue(&NSString::from_str(if !query.is_empty() {
                "No matches"
            } else if scope == 3 {
                "No archived chats"
            } else if scope == 1 {
                "No pinned chats"
            } else if scope == 2 {
                "No unread chats"
            } else {
                "No chats yet"
            }));
        self.empty.setHidden(!entries.is_empty());
        if *data.entries.borrow() != entries {
            data.entries.replace(entries);
            self.table.reloadData();
        }
        let index = selected.map_or(-1, |i| i as isize);
        if self.table.selectedRow() != index {
            let indexes = selected.map_or_else(NSIndexSet::new, NSIndexSet::indexSetWithIndex);
            self.table
                .selectRowIndexes_byExtendingSelection(&indexes, false);
            if index >= 0 {
                self.table.scrollRowToVisible(index);
            }
        }
        data.synchronizing.set(false);
    }
    pub(super) fn focus(&self, window: &NSWindow) {
        window.makeFirstResponder(Some(&self.table));
    }
    pub(super) fn context_row(&self) -> Option<(ChatId, String, bool, bool)> {
        let clicked = self.table.clickedRow();
        let row = usize::try_from(if clicked >= 0 {
            clicked
        } else {
            self.table.selectedRow()
        })
        .ok()?;
        self.data
            .ivars()
            .entries
            .borrow()
            .get(row)
            .map(|e| (e.id.clone(), e.title.clone(), e.pinned, e.archived))
    }
    pub(super) fn focus_search(&self, window: &NSWindow) {
        window.makeFirstResponder(Some(&self.search));
    }
    pub(super) fn history_request(&self) -> Intent {
        let mut query = self.filters.borrow().clone();
        query.query = self.search.stringValue().to_string();
        Intent::Search(query)
    }
    fn update_filters(&self, state: &ClientState) {
        let filters = self.filters.borrow();
        let mut entries = vec![
            ("reset".into(), "All chats".into(), false),
            (
                "pinned".into(),
                "Pinned".into(),
                filters.pinned == Some(true),
            ),
            (
                "unread".into(),
                "Unread".into(),
                filters.unread == Some(true),
            ),
            ("archived".into(), "Archived".into(), filters.archived),
        ];
        for (id, name) in [
            ("idle", "Ready"),
            ("running", "Working"),
            ("waiting", "Waiting for you"),
            ("interrupted", "Interrupted"),
            ("unconfirmed", "Delivery uncertain"),
        ] {
            entries.push((
                format!("status/{id}"),
                name.into(),
                filters.status.as_deref() == Some(id),
            ));
        }
        if let Some(h) = &state.host {
            for p in &h.projects {
                entries.push((
                    format!("project/{}", p.id),
                    p.name.clone(),
                    filters.project_id.as_ref() == Some(&p.id),
                ));
            }
            for p in &h.providers {
                entries.push((
                    format!("provider/{}", p.id),
                    p.name.clone(),
                    filters.provider_id.as_ref() == Some(&p.id),
                ));
            }
        }
        if *self.filter_names.borrow() == entries {
            return;
        }
        self.filter_names.replace(entries.clone());
        drop(filters);
        let mtm = self.view.mtm();
        let menu = NSMenu::new(mtm);
        menu.setAutoenablesItems(false);
        let title = NSMenuItem::new(mtm);
        title.setTitle(&NSString::from_str(if entries.iter().any(|i| i.2) {
            "Filtered"
        } else {
            "Filter"
        }));
        menu.addItem(&title);
        let mut groups = std::collections::BTreeMap::new();
        for (id, label, enabled) in entries {
            let group = id.split_once('/').map(|(group, _)| group.to_owned());
            let parent = if let Some(group) = group {
                groups
                    .entry(group.clone())
                    .or_insert_with(|| {
                        let item = NSMenuItem::new(mtm);
                        let child = NSMenu::new(mtm);
                        child.setAutoenablesItems(false);
                        item.setSubmenu(Some(&child));
                        item.setTitle(&NSString::from_str(match group.as_str() {
                            "status" => "Status",
                            "project" => "Project",
                            _ => "Agent",
                        }));
                        menu.addItem(&item);
                        child
                    })
                    .clone()
            } else {
                menu.clone()
            };
            let filters = self.filters.clone();
            let item = menu_action(mtm, &parent, &label, move || {
                {
                    let mut f = filters.borrow_mut();
                    match id.as_str() {
                        "reset" => *f = Default::default(),
                        "pinned" => f.pinned = (!enabled).then_some(true),
                        "unread" => f.unread = (!enabled).then_some(true),
                        "archived" => f.archived = !enabled,
                        _ => {
                            if let Some((group, id)) = id.split_once('/') {
                                let value = (!enabled).then(|| id.to_owned());
                                match group {
                                    "status" => f.status = value,
                                    "project" => f.project_id = value,
                                    _ => f.provider_id = value,
                                }
                            }
                        }
                    }
                }
                with_shell(|shell| shell.search_history());
            });
            item.setState(isize::from(enabled));
        }
        self.scope.setMenu(Some(&menu));
    }
}
