//! Main-thread ownership of the HWND tree and the Win32 ABI boundary.
#![expect(
    unsafe_code,
    reason = "typed Win32 messages and window lifetime management"
)]
use super::id;
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, VecDeque},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::*,
    UI::{
        Controls::*,
        HiDpi::*,
        Input::{Ime::*, KeyboardAndMouse::*},
        Shell::*,
        WindowsAndMessaging::*,
    },
};
pub(super) fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
pub(super) enum Event {
    Command(u16, u16),
    OpenLink(super::links::WebLink),
    Layout,
    Close,
    Drop(Vec<std::path::PathBuf>),
    PasteImage(Result<Vec<u8>, String>),
    Wake,
    Dpi,
}
thread_local! {static EVENTS:RefCell<VecDeque<Event>>=const{RefCell::new(VecDeque::new())};static CHANGING:Cell<bool>=const{Cell::new(false)};}
fn queue(event: Event) {
    EVENTS.with_borrow_mut(|q| q.push_back(event));
}
pub(super) fn next() -> Option<Event> {
    EVENTS.with_borrow_mut(VecDeque::pop_front)
}
const WAKE: u32 = WM_APP + 7;
pub(super) fn wake(handle: usize) {
    // SAFETY: this message carries no pointers. A destroyed HWND simply rejects the notification.
    unsafe {
        PostMessageW(handle as HWND, WAKE, 0, 0);
    }
}
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_NOTIFY if w == usize::from(id::TRANSCRIPT) && l != 0 => {
            use windows::Win32::UI::Controls::RichEdit::{EN_LINK, ENLINK};
            // SAFETY: WM_NOTIFY supplies at least NMHDR. Read the larger packed
            // ENLINK only for that exact event from our own RichEdit control.
            unsafe {
                let header = (l as *const NMHDR).read_unaligned();
                if header.code == EN_LINK
                    && header.hwndFrom == GetDlgItem(hwnd, i32::from(id::TRANSCRIPT))
                {
                    let event = (l as *const ENLINK).read_unaligned();
                    if event.msg == WM_LBUTTONUP
                        && let Ok(start) = usize::try_from(event.chrg.cpMin)
                        && let Some(link) = super::links::at(start)
                    {
                        queue(Event::OpenLink(link));
                        return 1;
                    }
                }
            }
            0
        }
        WM_CTLCOLORSTATIC => {
            // SAFETY: WM_CTLCOLORSTATIC supplies the live HDC. Use the window's
            // system palette, including user-selected high-contrast colors.
            unsafe {
                let dc = w as HDC;
                SetTextColor(dc, GetSysColor(COLOR_WINDOWTEXT));
                SetBkColor(dc, GetSysColor(COLOR_WINDOW));
                GetSysColorBrush(COLOR_WINDOW) as isize
            }
        }
        WM_COMMAND => {
            if !CHANGING.get() {
                queue(Event::Command(w as u16, (w >> 16) as u16));
            }
            0
        }
        WM_SIZE => {
            queue(Event::Layout);
            0
        }
        WM_CLOSE => {
            queue(Event::Close);
            0
        }
        WAKE => {
            queue(Event::Wake);
            0
        }
        WM_DESTROY => {
            // SAFETY: this callback is registered only for the main window.
            unsafe { PostQuitMessage(0) };
            0
        }
        WM_GETMINMAXINFO => {
            // SAFETY: WM_GETMINMAXINFO supplies a mutable MINMAXINFO for this call.
            unsafe {
                let dpi = GetDpiForWindow(hwnd).max(96) as i32;
                let info = &mut *(l as *mut MINMAXINFO);
                info.ptMinTrackSize = POINT {
                    x: 680 * dpi / 96,
                    y: 460 * dpi / 96,
                };
            }
            0
        }
        WM_DPICHANGED => {
            // SAFETY: the system supplies a RECT in physical pixels for this monitor transition.
            unsafe {
                let r = &*(l as *const RECT);
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            queue(Event::Dpi);
            0
        }
        WM_DROPFILES => {
            let h = w as HDROP;
            let files = drop_paths(h);
            // SAFETY: WM_DROPFILES transfers ownership of this shell drop handle.
            unsafe {
                DragFinish(h);
            }
            queue(Event::Drop(files));
            0
        }
        _ => {
            // SAFETY: forward unhandled parameters unchanged to the documented default procedure.
            unsafe { DefWindowProcW(hwnd, msg, w, l) }
        }
    }
}
pub(super) fn drop_paths(h: HDROP) -> Vec<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    // SAFETY: caller holds a shell HDROP through this entire synchronous read.
    unsafe {
        (0..DragQueryFileW(h, u32::MAX, null_mut(), 0))
            .map(|i| {
                let n = DragQueryFileW(h, i, null_mut(), 0);
                let mut buffer = vec![0u16; n as usize + 1];
                let used = DragQueryFileW(h, i, buffer.as_mut_ptr(), n + 1);
                std::ffi::OsString::from_wide(&buffer[..used as usize]).into()
            })
            .collect()
    }
}
pub(crate) fn alert(owner: HWND, title: &str, message: &str, style: u32) -> i32 {
    // SAFETY: strings are NUL terminated and live throughout the modal call.
    unsafe { MessageBoxW(owner, wide(message).as_ptr(), wide(title).as_ptr(), style) }
}
pub(super) struct Window {
    pub(super) hwnd: HWND,
    children: BTreeMap<u16, HWND>,
    font: HFONT,
    heading: HFONT,
    mono: HFONT,
}
impl Window {
    pub(super) fn new() -> Result<Self, String> {
        // SAFETY: initialize system control classes on this GUI thread. All pointers reference live stack data or static class atoms.
        unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            if InitCommonControlsEx(&INITCOMMONCONTROLSEX {
                dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
                dwICC: ICC_STANDARD_CLASSES | ICC_WIN95_CLASSES,
            }) == 0
            {
                return Err(last_error());
            }
            if LoadLibraryExW(
                wide("Msftedit.dll").as_ptr(),
                null_mut(),
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            )
            .is_null()
            {
                return Err(last_error());
            }
            let instance = GetModuleHandleW(null());
            let class = wide("AgentChat.MainWindow");
            let wc = WNDCLASSW {
                hInstance: instance,
                lpfnWndProc: Some(proc),
                lpszClassName: class.as_ptr(),
                hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                hIcon: LoadIconW(null_mut(), IDI_APPLICATION),
                hbrBackground: (COLOR_WINDOW + 1) as HBRUSH,
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(last_error());
            }
            let hwnd = CreateWindowExW(
                WS_EX_CONTROLPARENT,
                class.as_ptr(),
                wide("Agent Chat").as_ptr(),
                WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                1180,
                790,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if hwnd.is_null() {
                return Err(last_error());
            }
            DragAcceptFiles(hwnd, 1);
            let mut window = Self {
                hwnd,
                children: BTreeMap::new(),
                font: null_mut(),
                heading: null_mut(),
                mono: null_mut(),
            };
            window.new_fonts();
            Ok(window)
        }
    }
    pub(super) fn create(
        &mut self,
        id: u16,
        class: &str,
        text: &str,
        style: u32,
        edge: bool,
    ) -> Result<(), String> {
        // SAFETY: the parent is owned by this UI thread, child IDs are unique, and Win32 copies the strings.
        let h = unsafe {
            CreateWindowExW(
                if edge { WS_EX_CLIENTEDGE } else { 0 },
                wide(class).as_ptr(),
                wide(text).as_ptr(),
                WS_CHILD | style,
                0,
                0,
                10,
                10,
                self.hwnd,
                id as usize as HMENU,
                GetModuleHandleW(null()),
                null(),
            )
        };
        if h.is_null() {
            return Err(format!(
                "Cannot create {class} control {id}: {}",
                last_error()
            ));
        }
        self.children.insert(id, h);
        self.apply_font(id);
        Ok(())
    }
    pub(super) fn handle(&self, id: u16) -> HWND {
        self.children.get(&id).copied().unwrap_or(null_mut())
    }
    pub(super) fn send(&self, id: u16, msg: u32, w: usize, l: isize) -> isize {
        // SAFETY: callers use each control's documented message and keep any parameter buffers live until SendMessageW returns.
        unsafe { SendMessageW(self.handle(id), msg, w, l) }
    }
    pub(super) fn text(&self, id: u16) -> String {
        read(self.handle(id))
    }
    pub(super) fn set(&self, id: u16, value: &str) {
        let h = self.handle(id);
        if read(h) != value {
            set(h, value);
        }
    }
    pub(super) fn item(&self, id: u16, list: bool) -> Option<usize> {
        usize::try_from(self.send(id, if list { LB_GETCURSEL } else { CB_GETCURSEL }, 0, 0)).ok()
    }
    pub(super) fn choices(&self, id: u16, list: bool, items: &[String], index: Option<usize>) {
        self.send(id, WM_SETREDRAW, 0, 0);
        self.send(
            id,
            if list {
                LB_RESETCONTENT
            } else {
                CB_RESETCONTENT
            },
            0,
            0,
        );
        for name in items {
            self.send(
                id,
                if list { LB_ADDSTRING } else { CB_ADDSTRING },
                0,
                wide(name).as_ptr() as isize,
            );
        }
        self.send(
            id,
            if list { LB_SETCURSEL } else { CB_SETCURSEL },
            index.unwrap_or(usize::MAX),
            0,
        );
        self.send(id, WM_SETREDRAW, 1, 0);
        // SAFETY: invalidating an owned control schedules drawing after the content swap.
        unsafe {
            InvalidateRect(self.handle(id), null(), 1);
        }
    }
    pub(super) fn new_fonts(&mut self) {
        let old = [self.font, self.heading, self.mono];
        // SAFETY: CreateFontW copies face names; controls receive replacements before old owned fonts are deleted.
        unsafe {
            let dpi = self.dpi();
            let font = |name: &str, points: i32, weight: i32| {
                CreateFontW(
                    -points * dpi / 96,
                    0,
                    0,
                    0,
                    weight,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as u32,
                    0,
                    0,
                    CLEARTYPE_QUALITY as u32,
                    0,
                    wide(name).as_ptr(),
                )
            };
            self.font = font("Segoe UI", 14, 400);
            self.heading = font("Segoe UI", 21, 600);
            self.mono = font("Consolas", 14, 400);
            for &id in self.children.keys() {
                self.apply_font(id);
            }
            for h in old.into_iter().filter(|h| !h.is_null()) {
                DeleteObject(h);
            }
        }
    }
    fn apply_font(&self, id: u16) {
        self.send(
            id,
            WM_SETFONT,
            match id {
                id::TITLE => self.heading,
                id::DETAIL => self.mono,
                _ => self.font,
            } as usize,
            1,
        );
    }
    pub(super) fn dpi(&self) -> i32 {
        // SAFETY: the main window remains live until shutdown.
        unsafe { GetDpiForWindow(self.hwnd).max(96) as i32 }
    }
    fn px(&self, v: i32) -> i32 {
        v * self.dpi() / 96
    }
    pub(super) fn size(&self) -> (i32, i32) {
        let mut r = RECT::default();
        // SAFETY: GetClientRect writes to a live local RECT.
        unsafe {
            GetClientRect(self.hwnd, &mut r);
        }
        (r.right * 96 / self.dpi(), r.bottom * 96 / self.dpi())
    }
    pub(super) fn place(&self, id: u16, x: i32, y: i32, w: i32, h: i32) {
        let child = self.handle(id);
        // SAFETY: child belongs to the current GUI thread. SWP_NOACTIVATE preserves keyboard focus while streaming.
        unsafe {
            SetWindowPos(
                child,
                null_mut(),
                self.px(x),
                self.px(y),
                self.px(w.max(1)),
                self.px(h.max(1)),
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
    pub(super) fn hide(&self, id: u16) {
        // SAFETY: owned child window.
        unsafe {
            ShowWindow(self.handle(id), SW_HIDE);
        }
    }
    pub(super) fn enable(&self, id: u16, yes: bool) {
        // SAFETY: owned child window.
        unsafe {
            EnableWindow(self.handle(id), i32::from(yes));
        }
    }
    pub(super) fn focus(&self, id: u16) {
        // SAFETY: the requested control belongs to our GUI thread.
        unsafe {
            SetFocus(self.handle(id));
        }
    }
    pub(super) fn tab_order(&self, ids: &[u16]) {
        let mut previous = HWND_TOP;
        for id in ids {
            let child = self.handle(*id);
            // SAFETY: both handles are sibling windows owned by the UI thread. Changing
            // their Z-order sets the order used by IsDialogMessage for Tab navigation.
            unsafe {
                SetWindowPos(
                    child,
                    previous,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
            previous = child;
        }
    }
    pub(super) fn showing(&self) {
        // SAFETY: initialized top-level HWND.
        unsafe {
            ShowWindow(self.hwnd, SW_SHOWNORMAL);
            UpdateWindow(self.hwnd);
        }
    }
    pub(super) fn is_active(&self) -> bool {
        // SAFETY: compare handles only.
        unsafe { GetForegroundWindow() == self.hwnd }
    }
    pub(super) fn shutdown(&self) {
        // SAFETY: ordered on the owner thread, after successful checkpoint.
        unsafe {
            DestroyWindow(self.hwnd);
        }
    }
}
impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: child windows have been destroyed before their owned fonts are released.
        unsafe {
            if IsWindow(self.hwnd) != 0 {
                DestroyWindow(self.hwnd);
            }
            for f in [self.font, self.heading, self.mono] {
                if !f.is_null() {
                    DeleteObject(f);
                }
            }
        }
    }
}
pub(super) fn read(h: HWND) -> String {
    // SAFETY: the temporary buffer includes the terminator and is sized from the same-thread control.
    unsafe {
        let mut b = vec![0u16; GetWindowTextLengthW(h).max(0) as usize + 1];
        let n = GetWindowTextW(h, b.as_mut_ptr(), b.len() as i32);
        String::from_utf16_lossy(&b[..n.max(0) as usize])
    }
}
pub(super) fn set(h: HWND, s: &str) {
    let old = CHANGING.replace(true);
    // SAFETY: SetWindowTextW copies the live NUL-terminated string synchronously.
    unsafe {
        SetWindowTextW(h, wide(s).as_ptr());
    }
    CHANGING.set(old);
}
pub(super) fn last_error() -> String {
    std::io::Error::last_os_error().to_string()
}
pub(super) fn close(h: HWND) {
    // SAFETY: orderly shutdown is processed on the window owner thread.
    unsafe {
        PostMessageW(h, WM_CLOSE, 0, 0);
    }
}
pub(super) fn label_controls(w: &Window, labels: &[(u16, &str)]) -> Result<(), String> {
    use ::windows::{
        Win32::{
            Foundation::HWND as AccessibleWindow,
            System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            UI::Accessibility::{CLSID_AccPropServices, IAccPropServices, PROPID_ACC_NAME},
        },
        core::PCWSTR,
    };
    // SAFETY: the GUI owns the COM apartment and all annotated child windows.
    // Dynamic annotation copies each string and leaves the native control provider in place.
    unsafe {
        let service: IAccPropServices =
            CoCreateInstance(&CLSID_AccPropServices, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| e.to_string())?;
        for &(id, label) in labels {
            service
                .SetHwndPropStr(
                    AccessibleWindow(w.handle(id)),
                    OBJID_CLIENT as u32,
                    0,
                    PROPID_ACC_NAME,
                    PCWSTR(wide(label).as_ptr()),
                )
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
pub(crate) fn open_preview(owner: HWND, path: &std::path::Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: the caller supplies a freshly generated regular file with a whitelisted media extension.
    let res = unsafe {
        ShellExecuteW(
            owner,
            wide("open").as_ptr(),
            path.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    if res <= 32 {
        Err(format!(
            "Windows could not open the attachment preview ({res})."
        ))
    } else {
        Ok(())
    }
}
pub(super) fn redraw(h: HWND) {
    // SAFETY: the HWND is the caller's live child control.
    unsafe {
        InvalidateRect(h, null(), 1);
    }
}
pub(super) fn at_bottom(h: HWND) -> bool {
    let mut info = SCROLLINFO {
        cbSize: size_of::<SCROLLINFO>() as u32,
        fMask: SIF_RANGE | SIF_PAGE | SIF_POS,
        ..Default::default()
    };
    // SAFETY: GetScrollInfo writes to a sized stack structure for the window's standard vertical scrollbar.
    unsafe {
        GetScrollInfo(h, SB_VERT, &mut info) == 0
            || info.nPos.saturating_add(info.nPage as i32) >= info.nMax - 1
    }
}
pub(super) fn menu_bar(h: HWND) {
    // SAFETY: ownership of successfully appended submenus transfers to the main window's menu.
    unsafe {
        let bar = CreateMenu();
        for (name, actions) in [
            (
                "&File",
                vec![
                    (id::NEW, "&New Chat…\tCtrl+N"),
                    (id::PROJECT, "&Open Project…\tCtrl+O"),
                    (id::HOSTS, "Manage &Hosts…"),
                    (id::CLOSE, "E&xit"),
                ],
            ),
            (
                "&View",
                vec![
                    (id::FOCUS_SEARCH, "Search &History\tCtrl+K"),
                    (id::INBOX, "&Needs You\tCtrl+2"),
                    (id::INSPECT, "Conversation &Inspector\tCtrl+I"),
                ],
            ),
            (
                "&Conversation",
                vec![
                    (id::TOOLS, "Conversation &Actions…"),
                    (id::SETTINGS, "Session &Settings…"),
                    (id::FIND, "&Find in Conversation…\tCtrl+F"),
                    (id::PICK_FILE, "&Attach File…"),
                    (id::PREVIEW_DRAFT, "&Preview Draft Attachment…"),
                ],
            ),
        ] {
            let m = CreatePopupMenu();
            for (id, label) in actions {
                AppendMenuW(m, MF_STRING, id as usize, wide(label).as_ptr());
            }
            AppendMenuW(bar, MF_POPUP, m as usize, wide(name).as_ptr());
        }
        SetMenu(h, bar);
    }
}
pub(super) fn palette(w: &Window, anchor: u16, items: &[String]) -> Option<usize> {
    // SAFETY: the temporary popup and UTF-16 strings remain valid through synchronous menu tracking.
    unsafe {
        let m = CreatePopupMenu();
        if m.is_null() {
            return None;
        }
        for (i, name) in items.iter().enumerate() {
            AppendMenuW(m, MF_STRING, i + 1, wide(&name.replace('&', "&&")).as_ptr());
        }
        let mut r = RECT::default();
        GetWindowRect(w.handle(anchor), &mut r);
        let n = TrackPopupMenu(
            m,
            TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN,
            r.left,
            r.bottom,
            0,
            w.hwnd,
            null(),
        );
        DestroyMenu(m);
        usize::try_from(n - 1).ok()
    }
}
pub(super) fn pump(window: &Window) -> Result<bool, String> {
    let mut msg = MSG::default();
    // SAFETY: all MSG fields and HWNDs are consumed only on their owning GUI thread.
    unsafe {
        let result = GetMessageW(&mut msg, null_mut(), 0, 0);
        if result <= 0 {
            return if result == 0 {
                Ok(false)
            } else {
                Err(last_error())
            };
        }
        if msg.message == WM_KEYDOWN {
            let ctrl = GetKeyState(VK_CONTROL as i32) < 0;
            let shift = GetKeyState(VK_SHIFT as i32) < 0;
            let key = msg.wParam as u16;
            let compose = GetFocus() == window.handle(id::COMPOSE);
            if key == VK_RETURN && !ctrl && !shift && GetFocus() == window.handle(id::TRANSCRIPT) {
                let mut caret = 0u32;
                window.send(id::TRANSCRIPT, EM_GETSEL, (&raw mut caret) as usize, 0);
                if let Some(link) = super::links::at(caret as usize) {
                    queue(Event::OpenLink(link));
                    return Ok(true);
                }
            }
            if compose && ((ctrl && key == 0x56) || (shift && key == VK_INSERT)) {
                match super::clipboard::pasted_image(window.hwnd) {
                    Ok(Some(image)) => {
                        queue(Event::PasteImage(Ok(image)));
                        return Ok(true);
                    }
                    Err(e) => {
                        queue(Event::PasteImage(Err(e)));
                        return Ok(true);
                    }
                    Ok(None) => {} // Leave native text paste and selection handling to RichEdit.
                }
            }
            let shortcut = match (ctrl, key) {
                (true, 0x4e) => Some(id::NEW),
                (true, 0x4b) => Some(id::FOCUS_SEARCH),
                (true, 0x46) => Some(id::FIND),
                (true, 0x32) => Some(id::INBOX),
                (true, 0x49) => Some(id::INSPECT),
                (true, 0x4f) => Some(id::PROJECT),
                (_, VK_RETURN) if compose && !shift && !composing(msg.hwnd) => Some(id::SEND),
                (false, VK_RETURN) if GetFocus() == window.handle(id::SEARCH) => {
                    Some(id::APPLY_SEARCH)
                }
                (false, VK_RETURN) if GetFocus() == window.handle(id::LIST) => Some(id::OPEN_ROW),
                (false, VK_RETURN) if GetFocus() == window.handle(id::TRANSCRIPT) => {
                    Some(id::DISCLOSE)
                }
                (false, VK_RETURN) if GetFocus() == window.handle(id::INBOX_LIST) => {
                    Some(id::INBOX_OPEN)
                }
                (false, VK_ESCAPE)
                    if [
                        id::SECTION,
                        id::FILES,
                        id::ITEMS,
                        id::TASK,
                        id::DETAIL,
                        id::JUMP,
                        id::UPGRADE,
                    ]
                    .iter()
                    .any(|id| GetFocus() == window.handle(*id)) =>
                {
                    Some(id::INSPECT)
                }
                _ => None,
            };
            if let Some(id) = shortcut {
                queue(Event::Command(id, 0));
                return Ok(true);
            }
        }
        if IsDialogMessageW(window.hwnd, &msg) == 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
            if msg.message == WM_LBUTTONDBLCLK && msg.hwnd == window.handle(id::TRANSCRIPT) {
                queue(Event::Command(id::DISCLOSE, 0));
            }
        }
    }
    Ok(true)
}
fn composing(h: HWND) -> bool {
    // SAFETY: pair ImmGetContext with ImmReleaseContext on this same HWND.
    unsafe {
        let ctx = ImmGetContext(h);
        if ctx.is_null() {
            return false;
        }
        let active = ImmGetCompositionStringW(ctx, GCS_COMPSTR, null_mut(), 0) > 0;
        ImmReleaseContext(h, ctx);
        active
    }
}
