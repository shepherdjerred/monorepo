use super::with_shell;
use objc2::{
    MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, ProtocolObject, Sel},
    sel,
};
use objc2_app_kit::*;
use objc2_foundation::{NSArray, NSNotification, NSObject, NSObjectProtocol, NSString};

/// A local AppKit event monitor handles Escape only while the current inspector owns focus.
pub(super) struct InspectorKeys(Option<Retained<AnyObject>>);
impl InspectorKeys {
    pub(super) fn install() -> Self {
        let handler = block2::RcBlock::new(|raw: std::ptr::NonNull<NSEvent>| {
            // SAFETY: AppKit passes a live NSEvent for the duration of the synchronous callback.
            let event = unsafe { raw.as_ref() };
            let mut handled = false;
            if event.keyCode() == 53
                && !event.modifierFlags().intersects(
                    NSEventModifierFlags::Command
                        | NSEventModifierFlags::Control
                        | NSEventModifierFlags::Option
                        | NSEventModifierFlags::Shift,
                )
            {
                with_shell(|s| {
                    if s.inspector_has_focus() {
                        s.toggle_inspector();
                        handled = true;
                    }
                });
            }
            if handled {
                std::ptr::null_mut()
            } else {
                raw.as_ptr()
            }
        });
        // SAFETY: the block returns the unchanged event pointer, or nil to consume Escape.
        Self(unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
        })
    }
}
impl Drop for InspectorKeys {
    fn drop(&mut self) {
        if let Some(monitor) = &self.0 {
            // SAFETY: this is the opaque token returned by the matching event-monitor registration.
            unsafe {
                NSEvent::removeMonitor(monitor);
            }
        }
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "AgentChatApplicationDelegate"]
    pub(super) struct Delegate;
    // SAFETY: inherits the NSObject protocol implementation.
    unsafe impl NSObjectProtocol for Delegate {}
    // SAFETY: all selectors use the AppKit delegate protocol signatures.
    unsafe impl NSApplicationDelegate for Delegate {
        #[unsafe(method(applicationShouldTerminate:))]
        fn checkpoint_before_quit(&self,_app:&NSApplication)->NSApplicationTerminateReply{
            let mut saved=true;with_shell(|s|saved=s.checkpoint());
            if saved{NSApplicationTerminateReply::TerminateNow}else{NSApplicationTerminateReply::TerminateCancel}
        }
        #[unsafe(method(applicationDidFinishLaunching:))]
        fn launched(&self, _note: &NSNotification) {
            with_shell(|s| s.window.makeKeyAndOrderFront(None));
            NSApplication::sharedApplication(self.mtm()).activate();
        }
        #[unsafe(method(applicationDidBecomeActive:))]
        fn active(&self,_note:&NSNotification){with_shell(|s|s.mark_read());}
        #[unsafe(method(applicationShouldTerminateAfterLastWindowClosed:))]
        fn terminate_on_close(&self, _app: &NSApplication) -> bool { true }
        #[unsafe(method(applicationShouldHandleReopen:hasVisibleWindows:))]
        fn reopen(&self, _app:&NSApplication, visible:bool) -> bool {
            if !visible {with_shell(|s| s.window.makeKeyAndOrderFront(None));}
            true
        }
    }
    // SAFETY: an outside click and Escape both invoke this documented callback on the main thread.
    unsafe impl NSPopoverDelegate for Delegate{
        #[unsafe(method(popoverWillClose:))]
        fn popover_will_close(&self,_note:&NSNotification){with_shell(|s|s.popover_will_close());}
    }
    impl Delegate {
        #[unsafe(method(newChat:))]
        fn new_chat(&self, _sender: Option<&AnyObject>) {with_shell(|s| s.new_chat());}
        #[unsafe(method(openProject:))]
        fn open_project(&self, _sender: Option<&AnyObject>) {with_shell(|s| s.open_project());}
        #[unsafe(method(manageHosts:))]
        fn hosts(&self, _sender: Option<&AnyObject>) {with_shell(|s| s.hosts());}
        #[unsafe(method(showChatList:))]
        fn chats(&self, _sender: Option<&AnyObject>) {with_shell(|s| s.focus_sidebar());}
        #[unsafe(method(showNeedsYou:))]
        fn inbox(&self, _sender: Option<&AnyObject>) {with_shell(|s| s.show_inbox(true));}
        #[unsafe(method(searchHistory:))]
        fn history(&self, _sender: Option<&AnyObject>) { with_shell(|s|s.focus_search()); }
        #[unsafe(method(findInConversation:))]
        fn find(&self, sender:&NSMenuItem) { with_shell(|s|s.find(sender)); }
        #[unsafe(method(toggleAgentInspector:))]
        fn inspector(&self,_sender:Option<&AnyObject>){with_shell(|s|s.toggle_inspector());}
        #[unsafe(method(agentDetailResized:))]
        fn resized(&self,_note:&NSNotification){with_shell(|s|s.schedule_layout());}
    }
    // SAFETY: all selectors implement NSToolbarDelegate's declared signatures.
    unsafe impl NSToolbarDelegate for Delegate {
        #[unsafe(method_id(toolbar:itemForItemIdentifier:willBeInsertedIntoToolbar:))]
        fn item(&self, _toolbar:&NSToolbar, id:&NSString, _inserting:bool) -> Option<Retained<NSToolbarItem>> {
            self.make_item(id)
        }
        #[unsafe(method_id(toolbarAllowedItemIdentifiers:))]
        fn allowed(&self, _toolbar:&NSToolbar) -> Retained<NSArray<NSString>> { toolbar_ids() }
        #[unsafe(method_id(toolbarDefaultItemIdentifiers:))]
        fn defaults(&self, _toolbar:&NSToolbar) -> Retained<NSArray<NSString>> { toolbar_ids() }
    }
);
impl Delegate {
    pub(super) fn observe_detail(&self, view: &NSView) {
        view.setPostsFrameChangedNotifications(true);
        // SAFETY: this retained main-thread application delegate implements agentDetailResized:
        // and receives notifications only from the active detail view's main-thread layout.
        unsafe {
            objc2_foundation::NSNotificationCenter::defaultCenter()
                .addObserver_selector_name_object(
                    self,
                    sel!(agentDetailResized:),
                    Some(NSViewFrameDidChangeNotification),
                    Some(view),
                );
        }
    }
    pub(super) fn new(mtm: MainThreadMarker) -> Retained<Self> {
        // SAFETY: this NSObject subclass has no ivars requiring initialization.
        unsafe { msg_send![Self::alloc(mtm), init] }
    }
    fn make_item(&self, id: &NSString) -> Option<Retained<NSToolbarItem>> {
        let (title, symbol, action) = match id.to_string().as_str() {
            "AgentChatNew" => ("New Chat", "square.and.pencil", sel!(newChat:)),
            "AgentChatHosts" => ("Manage Hosts", "desktopcomputer", sel!(manageHosts:)),
            "AgentChatInspector" => (
                "Toggle Inspector",
                "sidebar.trailing",
                sel!(toggleAgentInspector:),
            ),
            "AgentChatActions" => {
                let item =
                    NSToolbarItem::initWithItemIdentifier(NSToolbarItem::alloc(self.mtm()), id);
                let label = NSString::from_str("Conversation actions");
                item.setLabel(&label);
                item.setToolTip(Some(&label));
                item.setAutovalidates(false);
                return Some(item);
            }
            _ => return None,
        };
        let item = NSToolbarItem::initWithItemIdentifier(NSToolbarItem::alloc(self.mtm()), id);
        let title = NSString::from_str(title);
        item.setLabel(&title);
        item.setToolTip(Some(&title));
        item.setImage(
            NSImage::imageWithSystemSymbolName_accessibilityDescription(
                &NSString::from_str(symbol),
                Some(&title),
            )
            .as_deref(),
        );
        // SAFETY: the retained app delegate implements each chosen action with a sender argument.
        unsafe {
            item.setTarget(Some(self));
            item.setAction(Some(action));
        }
        Some(item)
    }
}

fn toolbar_ids() -> Retained<NSArray<NSString>> {
    // SAFETY: AppKit exports these immutable, process-lifetime NSString constants.
    let flexible = unsafe { NSToolbarFlexibleSpaceItemIdentifier };
    NSArray::from_slice(&[
        &NSString::from_str("AgentChatActions"),
        flexible,
        // SAFETY: standard toolbar items are owned and provided by AppKit.
        unsafe { NSToolbarToggleSidebarItemIdentifier },
        &NSString::from_str("AgentChatHosts"),
        &NSString::from_str("AgentChatNew"),
        &NSString::from_str("AgentChatInspector"),
    ])
}

pub(super) fn toolbar(mtm: MainThreadMarker, delegate: &Delegate) -> Retained<NSToolbar> {
    let toolbar = NSToolbar::initWithIdentifier(
        NSToolbar::alloc(mtm),
        &NSString::from_str("AgentChatWorkspace"),
    );
    toolbar.setDelegate(Some(ProtocolObject::from_ref(delegate)));
    toolbar.setDisplayMode(NSToolbarDisplayMode::IconOnly);
    toolbar
}

fn submenu(mtm: MainThreadMarker, bar: &NSMenu, title: &str) -> Retained<NSMenu> {
    let item = NSMenuItem::new(mtm);
    let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(title));
    item.setTitle(&NSString::from_str(title));
    item.setSubmenu(Some(&menu));
    bar.addItem(&item);
    menu
}

fn item(
    mtm: MainThreadMarker,
    menu: &NSMenu,
    title: &str,
    key: &str,
    action: Sel,
    target: Option<&Delegate>,
) -> Retained<NSMenuItem> {
    // SAFETY: each selector is either a standard responder-chain action or the matching
    // one-argument method of the retained application delegate.
    unsafe {
        let item = NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(title),
            Some(action),
            &NSString::from_str(key),
        );
        if let Some(target) = target {
            item.setTarget(Some(target));
        }
        menu.addItem(&item);
        item
    }
}

pub(super) fn install(mtm: MainThreadMarker, app: &NSApplication, delegate: &Delegate) {
    let bar = NSMenu::new(mtm);
    let app_menu = submenu(mtm, &bar, "Agent Chat");
    item(
        mtm,
        &app_menu,
        "About Agent Chat",
        "",
        sel!(orderFrontStandardAboutPanel:),
        None,
    );
    app_menu.addItem(&NSMenuItem::separatorItem(mtm));
    item(mtm, &app_menu, "Hide Agent Chat", "h", sel!(hide:), None);
    item(
        mtm,
        &app_menu,
        "Quit Agent Chat",
        "q",
        sel!(terminate:),
        None,
    );
    let file = submenu(mtm, &bar, "File");
    item(mtm, &file, "New Chat…", "n", sel!(newChat:), Some(delegate));
    item(
        mtm,
        &file,
        "Open Project…",
        "o",
        sel!(openProject:),
        Some(delegate),
    );
    item(
        mtm,
        &file,
        "Manage Hosts…",
        ",",
        sel!(manageHosts:),
        Some(delegate),
    );
    file.addItem(&NSMenuItem::separatorItem(mtm));
    item(mtm, &file, "Close Window", "w", sel!(performClose:), None);
    let edit = submenu(mtm, &bar, "Edit");
    item(mtm, &edit, "Undo", "z", sel!(undo:), None);
    item(mtm, &edit, "Redo", "Z", sel!(redo:), None);
    edit.addItem(&NSMenuItem::separatorItem(mtm));
    for (name, key, action) in [
        ("Cut", "x", sel!(cut:)),
        ("Copy", "c", sel!(copy:)),
        ("Paste", "v", sel!(paste:)),
        ("Select All", "a", sel!(selectAll:)),
    ] {
        item(mtm, &edit, name, key, action, None);
    }
    edit.addItem(&NSMenuItem::separatorItem(mtm));
    for (name, key, tag) in [
        (
            "Find in Conversation…",
            "f",
            NSTextFinderAction::ShowFindInterface,
        ),
        ("Find Next", "g", NSTextFinderAction::NextMatch),
        ("Find Previous", "G", NSTextFinderAction::PreviousMatch),
    ] {
        item(
            mtm,
            &edit,
            name,
            key,
            sel!(findInConversation:),
            Some(delegate),
        )
        .setTag(tag.0);
    }
    item(
        mtm,
        &edit,
        "Search History…",
        "k",
        sel!(searchHistory:),
        Some(delegate),
    );
    let view = submenu(mtm, &bar, "View");
    item(
        mtm,
        &view,
        "Show or Hide Inspector",
        "i",
        sel!(toggleAgentInspector:),
        Some(delegate),
    )
    .setKeyEquivalentModifierMask(NSEventModifierFlags::Command | NSEventModifierFlags::Option);
    item(
        mtm,
        &view,
        "Show Chat List",
        "1",
        sel!(showChatList:),
        Some(delegate),
    );
    let windows = submenu(mtm, &bar, "Window");
    item(
        mtm,
        &view,
        "Needs You",
        "2",
        sel!(showNeedsYou:),
        Some(delegate),
    );
    item(
        mtm,
        &windows,
        "Minimize",
        "m",
        sel!(performMiniaturize:),
        None,
    );
    item(mtm, &windows, "Zoom", "", sel!(performZoom:), None);
    app.setWindowsMenu(Some(&windows));
    app.setMainMenu(Some(&bar));
}
