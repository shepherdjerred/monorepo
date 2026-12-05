use super::{
    controls::{bind, button, column, inset, label, row},
    with_shell,
};
use agent_chat_client::{ClientState, HostIdentity, Intent};
use agent_chat_protocol::{ChatId, WorkState};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::ProtocolObject,
};
use objc2_app_kit::*;
use objc2_foundation::{NSIndexSet, NSNotification, NSObject, NSObjectProtocol, NSString};
use std::cell::RefCell;

#[derive(Clone, PartialEq, Eq)]
struct Entry {
    host: HostIdentity,
    chat: ChatId,
    sequence: u64,
    title: String,
    request: String,
    context: String,
    reason: String,
    online: bool,
    recovery: bool,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AgentChatAttentionTable"]
    #[ivars = RefCell<Vec<Entry>>]
    struct Data;
    // SAFETY: AppKit calls the documented table data source on its owning main thread.
    unsafe impl NSObjectProtocol for Data {}
    // SAFETY: the table is read-only and provides no optional editing selectors.
    unsafe impl NSControlTextEditingDelegate for Data {}
    // SAFETY: the main-thread table reads this immutable row count for its retained data.
    unsafe impl NSTableViewDataSource for Data {
        #[unsafe(method(numberOfRowsInTableView:))]
        fn count(&self,_table:&NSTableView)->isize { self.ivars().borrow().len() as isize }
    }
    // SAFETY: AppKit owns selection notifications and expects these exact view-based signatures.
    unsafe impl NSTableViewDelegate for Data {
        #[unsafe(method(tableViewSelectionDidChange:))]
        fn changed(&self,_notification:&NSNotification) { with_shell(|s|s.inbox_selection()); }
        #[unsafe(method_id(tableView:viewForTableColumn:row:))]
        fn cell(&self,_table:&NSTableView,_column:Option<&NSTableColumn>,index:isize)->Option<Retained<NSView>> {
            self.cell_for(index)
        }
    }
);
impl Data {
    fn cell_for(&self, index: isize) -> Option<Retained<NSView>> {
        let rows = self.ivars().borrow();
        let r = rows.get(usize::try_from(index).ok()?)?;
        let stack = column(self.mtm(), 2.);
        let title = label(self.mtm(), &format!("{}  ·  {}", r.request, r.title));
        title.setFont(Some(&NSFont::boldSystemFontOfSize(13.)));
        title.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        let context = label(self.mtm(), &r.context);
        context.setTextColor(Some(&NSColor::secondaryLabelColor()));
        context.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        stack.addArrangedSubview(&title);
        let reason = label(self.mtm(), &r.reason);
        reason.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        stack.addArrangedSubview(&reason);
        stack.addArrangedSubview(&context);
        stack.setAccessibilityLabel(Some(&NSString::from_str(&format!(
            "{}, {}, {}, {}",
            r.request, r.title, r.context, r.reason
        ))));
        Some(stack.into_super())
    }
}

pub(super) struct Inbox {
    pub(super) view: Retained<NSStackView>,
    table: Retained<NSTableView>,
    data: Retained<Data>,
    status: Retained<NSTextField>,
    detail: Retained<NSTextField>,
    open: Retained<NSButton>,
}

impl Inbox {
    pub(super) fn new(mtm: MainThreadMarker) -> Self {
        let view = column(mtm, 12.);
        inset(&view, 20.);
        let head = row(mtm, 8.);
        let title = label(mtm, "Needs You");
        title.setFont(Some(&NSFont::boldSystemFontOfSize(20.)));
        head.addArrangedSubview(&title);
        head.addArrangedSubview(&button(mtm, "Done", || with_shell(|s| s.show_inbox(false))));
        view.addArrangedSubview(&head);
        let status = NSTextField::wrappingLabelWithString(&NSString::from_str(""), mtm);
        status.setTextColor(Some(&NSColor::secondaryLabelColor()));
        let table = NSTableView::new(mtm);
        table.setStyle(NSTableViewStyle::Inset);
        table.setHeaderView(None);
        table.setRowHeight(66.);
        table.setAccessibilityLabel(Some(&NSString::from_str("Requests across hosts")));
        table.setAccessibilityIdentifier(Some(&NSString::from_str("inbox.requests")));
        let col = NSTableColumn::initWithIdentifier(
            NSTableColumn::alloc(mtm),
            &NSString::from_str("request"),
        );
        table.addTableColumn(&col);
        table.setColumnAutoresizingStyle(
            NSTableViewColumnAutoresizingStyle::UniformColumnAutoresizingStyle,
        );
        // SAFETY: the data source remains retained for the entire table lifetime.
        let data: Retained<Data> = unsafe {
            let obj = Data::alloc(mtm).set_ivars(RefCell::new(Vec::new()));
            let data: Retained<Data> = msg_send![super(obj), init];
            table.setDataSource(Some(ProtocolObject::from_ref(&*data)));
            table.setDelegate(Some(ProtocolObject::from_ref(&*data)));
            data
        };
        let scroll = NSScrollView::new(mtm);
        scroll.setHasVerticalScroller(true);
        scroll.setAutohidesScrollers(true);
        scroll.setDocumentView(Some(&table));
        let detail = NSTextField::wrappingLabelWithString(&NSString::from_str(""), mtm);
        detail.setSelectable(true);
        detail.setMaximumNumberOfLines(4);
        for v in [&*status as &NSView, &scroll, &detail] {
            view.addArrangedSubview(v);
            v.widthAnchor()
                .constraintEqualToAnchor_constant(&view.widthAnchor(), -40.)
                .setActive(true);
        }
        let open = button(mtm, "Open Request", || with_shell(|s| s.open_inbox_row()));
        open.setKeyEquivalent(&NSString::from_str("\r"));
        view.addArrangedSubview(&open);
        bind(mtm, &table, || with_shell(|s| s.open_inbox_row()));
        // SAFETY: the selector and target were just installed on this same table by bind.
        unsafe {
            table.setDoubleAction(table.action());
            table.setAction(None);
        }
        view.setHidden(true);
        Self {
            view,
            table,
            data,
            status,
            detail,
            open,
        }
    }
    pub(super) fn focus(&self, window: &NSWindow) {
        window.makeFirstResponder(Some(&self.table));
    }
    pub(super) fn update(&self, state: &ClientState) {
        let mut rows = Vec::new();
        let mut availability = Vec::new();
        for host in state.attention_hosts() {
            if let Some(reason) = &host.status {
                let seen = host
                    .last_seen
                    .and_then(|t| t.elapsed().ok())
                    .map(|elapsed| {
                        let seconds = elapsed.as_secs();
                        if seconds < 60 {
                            format!(" · Last checked {seconds}s ago")
                        } else if seconds < 3600 {
                            format!(" · Last checked {}m ago", seconds / 60)
                        } else {
                            format!(" · Last checked {}h ago", seconds / 3600)
                        }
                    })
                    .unwrap_or_default();
                availability.push(format!("{} · {reason}{seen}", host.source.name));
            }
            for item in host.entries.iter().filter(|item| item.needs_you()) {
                let mut context =
                    format!("{} · {} · {}", host.source.name, item.project, item.agent);
                for (count, label) in [
                    (item.children, "child agent"),
                    (item.commands, "background command"),
                ] {
                    if count > 0 {
                        context.push_str(&format!(
                            " · {count} {label}{}",
                            if count == 1 { "" } else { "s" }
                        ));
                    }
                }
                if host.status.is_some() {
                    context.push_str(" · Last known");
                }
                rows.push(Entry {
                    host: host.source.identity.clone(),
                    chat: item.chat.id.clone(),
                    sequence: item.sequence,
                    title: item.chat.title.clone(),
                    reason: item.reason.clone(),
                    request: if item.state == WorkState::NeedsRecovery {
                        "Needs recovery"
                    } else {
                        item.request.unwrap_or_default().label()
                    }
                    .into(),
                    context,
                    recovery: item.state == WorkState::NeedsRecovery,
                    online: host.status.is_none(),
                });
            }
        }
        let count = rows.len();
        let confirmed = rows.iter().filter(|r| r.online).count();
        let mut heading = match confirmed {
            0 if !availability.is_empty() => "No confirmed open requests".into(),
            0 if state.attention.is_empty() => "Connect a host to see its requests.".into(),
            0 => "No requests need your attention.".into(),
            1 => "1 open request".into(),
            n => format!("{n} open requests"),
        };
        if !availability.is_empty() {
            heading.push_str(&format!("\n{}", availability.join("\n")));
        }
        self.status.setStringValue(&NSString::from_str(&heading));
        self.status
            .setAccessibilityLabel(Some(&NSString::from_str(&heading)));
        if *self.data.ivars().borrow() != rows {
            let previous = self.selected();
            let index = previous
                .and_then(|r| {
                    rows.iter().position(|n| {
                        n.host == r.host && n.chat == r.chat && n.sequence == r.sequence
                    })
                })
                .unwrap_or(0);
            self.data.ivars().replace(rows);
            self.table.reloadData();
            if count > 0 {
                self.table.selectRowIndexes_byExtendingSelection(
                    &NSIndexSet::indexSetWithIndex(index),
                    false,
                );
            }
        }
        self.selection();
    }
    fn selected(&self) -> Option<Entry> {
        self.data
            .ivars()
            .borrow()
            .get(usize::try_from(self.table.selectedRow()).ok()?)
            .cloned()
    }
    pub(super) fn selection(&self) {
        let row = self.selected();
        self.open.setEnabled(row.as_ref().is_some_and(|r| r.online));
        self.open.setTitle(&NSString::from_str(
            if row.as_ref().is_some_and(|r| r.recovery) {
                "Review Recovery"
            } else {
                "Open Request"
            },
        ));
        self.detail.setStringValue(&NSString::from_str(
            row.as_ref().map_or("", |r| r.reason.as_str()),
        ));
        self.detail.setHidden(row.is_none());
        self.open.setHidden(row.is_none());
    }
    pub(super) fn intent(&self) -> Option<Intent> {
        let row = self.selected().filter(|r| r.online)?;
        Some(Intent::OpenAttention(row.host, row.chat, row.sequence))
    }
}
