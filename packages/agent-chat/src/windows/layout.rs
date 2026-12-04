use super::{App, id::*, native::Window};
use windows_sys::Win32::UI::{Controls::*, WindowsAndMessaging::*};
pub(super) fn controls(w: &mut Window) -> Result<(), String> {
    for (id, title) in [
        (NEW, "New Chat"),
        (INBOX, "Needs You"),
        (HOSTS, "Hosts…"),
        (PROJECT, "Open Project…"),
        (OPEN_ROW, "Open"),
        (FILTER, "Filter…"),
        (MORE, "Show More"),
        (INSPECT, "Inspector"),
        (TOOLS, "Conversation…"),
        (SEND, "Send"),
        (STOP, "Stop"),
        (STEER, "Steer"),
        (ATTACH, "Add…"),
        (SETTINGS, "Session…"),
        (RESPOND, "Respond"),
        (REPLY_SEND, "Send Answer"),
        (RECOVER, "Review Recovery…"),
        (INBOX_OPEN, "Open Request"),
        (CONNECT, "Connect to a Host…"),
        (RETRY, "Reconnect"),
        (JUMP, "Show in Conversation"),
        (TASK, "Actions…"),
        (UPGRADE, "Upgrade Worker…"),
        (BUILDS, "Build Details…"),
        (SUGGEST, "Suggestions…"),
    ] {
        w.create(
            id,
            "BUTTON",
            title,
            WS_TABSTOP | BS_PUSHBUTTON as u32,
            false,
        )?;
    }
    for (id, label) in [
        (HOST_LABEL, "Host"),
        (TITLE, "Agent Chat"),
        (STATUS, ""),
        (NOTICE, ""),
        (REQUEST, ""),
        (ATTACHMENTS, ""),
        (
            WELCOME,
            "Start a conversation by opening a project on this PC or connecting to a host.",
        ),
        (INPUT_LABEL, "Message"),
        (INSPECT_LABEL, "Inspector"),
        (WORKER, ""),
    ] {
        w.create(id, "STATIC", label, 0x80, false)?; // SS_NOPREFIX, left aligned
    }
    for id in [HOST, CHOICES, SECTION, ITEMS, FILES] {
        w.create(
            id,
            "COMBOBOX",
            "",
            WS_TABSTOP | CBS_DROPDOWNLIST as u32 | WS_VSCROLL,
            true,
        )?;
    }
    for id in [LIST, INBOX_LIST] {
        w.create(
            id,
            "LISTBOX",
            "",
            WS_TABSTOP | WS_VSCROLL | LBS_NOTIFY as u32 | LBS_NOINTEGRALHEIGHT as u32,
            true,
        )?;
    }
    for (id, name) in [
        (SEARCH, "Search chat history"),
        (REPLY, "Write your answer"),
    ] {
        w.create(id, "EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL as u32, true)?;
        w.send(
            id,
            EM_SETCUEBANNER,
            0,
            super::native::wide(name).as_ptr() as isize,
        );
    }
    for id in [TRANSCRIPT, COMPOSE, DETAIL, INBOX_DETAIL] {
        let mode = if id == COMPOSE {
            ES_WANTRETURN
        } else {
            ES_READONLY
        };
        w.create(
            id,
            "RICHEDIT50W",
            "",
            WS_TABSTOP | WS_VSCROLL | ES_MULTILINE as u32 | ES_AUTOVSCROLL as u32 | mode as u32,
            id == COMPOSE,
        )?;
        w.send(id, WM_USER + 53, 0, 0x7fff_ffff); // EM_EXLIMITTEXT
    }
    // RichEdit starts with an empty event mask. Subscribe only the editable composer.
    w.send(COMPOSE, WM_USER + 69, 0, 1); // EM_SETEVENTMASK, ENM_CHANGE
    use windows::Win32::UI::Controls::RichEdit::{EM_SETEVENTMASK, ENM_LINK};
    w.send(TRANSCRIPT, EM_SETEVENTMASK, 0, ENM_LINK as isize);
    super::native::label_controls(
        w,
        &[
            (HOST, "Host"),
            (LIST, "Conversations"),
            (SEARCH, "Search conversations"),
            (TRANSCRIPT, "Conversation transcript"),
            (COMPOSE, "Message"),
            (CHOICES, "Response choices"),
            (REPLY, "Written answer"),
            (SECTION, "Inspector section"),
            (ITEMS, "Activity item"),
            (FILES, "Changed file"),
            (DETAIL, "Inspector details"),
            (INBOX_LIST, "Requests needing attention"),
            (INBOX_DETAIL, "Request details"),
        ],
    )?;
    w.choices(
        SECTION,
        false,
        &[
            "Activity".into(),
            "Agents".into(),
            "Plan".into(),
            "Changes".into(),
        ],
        Some(0),
    );
    super::native::menu_bar(w.hwnd);
    w.tab_order(&[
        HOST,
        HOSTS,
        NEW,
        INBOX,
        SEARCH,
        FILTER,
        LIST,
        MORE,
        PROJECT,
        CONNECT,
        INSPECT,
        TRANSCRIPT,
        CHOICES,
        RESPOND,
        REPLY,
        REPLY_SEND,
        RECOVER,
        COMPOSE,
        SUGGEST,
        ATTACH,
        SETTINGS,
        TOOLS,
        STOP,
        STEER,
        SEND,
        INBOX_LIST,
        INBOX_DETAIL,
        INBOX_OPEN,
        SECTION,
        ITEMS,
        FILES,
        DETAIL,
        JUMP,
        TASK,
        BUILDS,
        UPGRADE,
        RETRY,
    ]);
    Ok(())
}
impl App {
    pub(super) fn layout(&self) {
        let (width, height) = self.w.size();
        let side = if width < 850 { 184 } else { 228 };
        let pad = 12;
        self.w.place(HOST_LABEL, pad, 14, side - pad * 2, 18);
        self.w.place(HOST, pad, 34, side - pad * 2, 220);
        let new_width = if side < 200 { 65 } else { 82 };
        self.w.place(NEW, pad, 68, new_width, 29);
        self.w.place(
            INBOX,
            pad + new_width + 5,
            68,
            side - 2 * pad - new_width - 5,
            29,
        );
        self.w.place(SEARCH, pad, 108, side - 24, 26);
        self.w.place(FILTER, pad, 141, 65, 25);
        self.w.place(HOSTS, side - 85, 141, 72, 25);
        let more = self.state.history_more;
        self.w.place(
            LIST,
            pad,
            176,
            side - 24,
            height - 176 - if more { 48 } else { 14 },
        );
        if more {
            self.w.place(MORE, pad, height - 40, side - 24, 27);
        } else {
            self.w.hide(MORE);
        }
        self.w.hide(OPEN_ROW);
        let x = side + 16;
        let right = width - 16;
        let inspect = self.inspector && self.chat().is_some() && !self.inbox;
        let narrow = inspect && width < 960;
        let iw = if inspect && !narrow {
            ((width - x) / 3).clamp(244, 365)
        } else {
            0
        };
        let end = right - if iw > 0 { iw + 16 } else { 0 };
        let measure = (end - x).min(790);
        let left = x + ((end - x - measure) / 2).max(0);
        self.w.place(TITLE, x, 12, (end - x - 110).max(90), 30);
        self.w.place(STATUS, x, 45, end - x, 25);
        let has = self.chat().is_some();
        if has && !self.inbox {
            self.w.place(INSPECT, end - 88, 12, 88, 27);
        } else {
            self.w.hide(INSPECT);
        }
        let foot = if self.state.notice.is_empty() {
            self.w.hide(NOTICE);
            self.w.hide(RETRY);
            height - 12
        } else {
            self.w
                .place(NOTICE, x, height - 55, (right - x - 112).max(50), 48);
            self.w.place(RETRY, right - 110, height - 48, 110, 28);
            height - 63
        };
        let show_chat = has && !self.inbox && !narrow;
        if self.inbox {
            self.w
                .place(INBOX_LIST, x, 82, right - x, (foot - 222).max(80));
            self.w.place(INBOX_DETAIL, x, foot - 125, right - x, 82);
            self.w.place(INBOX_OPEN, x, foot - 33, 126, 30);
        } else {
            for id in [INBOX_LIST, INBOX_DETAIL, INBOX_OPEN] {
                self.w.hide(id);
            }
        }
        if !has && !self.inbox {
            self.w.place(WELCOME, x, 103, right - x, 60);
            self.w.place(PROJECT, x, 174, 132, 34);
            self.w.place(CONNECT, x + 143, 174, 153, 34);
        } else {
            for id in [WELCOME, PROJECT, CONNECT] {
                self.w.hide(id);
            }
        }
        if show_chat {
            let active = matches!(
                self.state.state.status,
                super::TurnStatus::Running | super::TurnStatus::Waiting { .. }
            );
            let mut bottom = foot;
            self.w.place(SEND, left + measure - 76, bottom - 29, 76, 29);
            let steer = active
                && self.state.state.capabilities.steer
                && self.state.state.provider_turn.is_some();
            let stacked = measure < 470 && steer;
            let menu_y = bottom - 29 - if stacked { 34 } else { 0 };
            self.w.place(ATTACH, left, menu_y, 57, 29);
            self.w.place(SETTINGS, left + 64, menu_y, 75, 29);
            self.w.place(TOOLS, left + 146, menu_y, 108, 29);
            let mut edge = left + measure - 82;
            if active {
                edge -= 62;
                self.w.place(STOP, edge, bottom - 29, 57, 29);
            } else {
                self.w.hide(STOP);
            }
            if active
                && self.state.state.capabilities.steer
                && self.state.state.provider_turn.is_some()
            {
                self.w.place(STEER, edge - 65, bottom - 29, 60, 29);
            } else {
                self.w.hide(STEER);
            }
            bottom -= if stacked { 70 } else { 36 };
            self.w.place(COMPOSE, left, bottom - 68, measure, 68);
            bottom -= 73;
            if !self.suggestions.is_empty() {
                self.w
                    .place(SUGGEST, left + measure - 110, bottom - 23, 110, 22);
            } else {
                self.w.hide(SUGGEST);
            }
            self.w.place(INPUT_LABEL, left, bottom - 21, 94, 19);
            bottom -= 24;
            if self.state.draft_parts.is_empty() {
                self.w.hide(ATTACHMENTS);
            } else {
                self.w.place(ATTACHMENTS, left, bottom - 24, measure, 22);
                bottom -= 26;
            }
            if self.state.state.recovery_sequence.is_some() {
                self.w.place(RECOVER, left, bottom - 29, 145, 27);
                bottom -= 34;
            } else {
                self.w.hide(RECOVER);
            }
            if let Some(d) = &self.decision {
                if d.accepts_text {
                    self.w.place(REPLY, left, bottom - 28, measure - 106, 26);
                    self.w
                        .place(REPLY_SEND, left + measure - 102, bottom - 28, 102, 26);
                    bottom -= 32;
                } else {
                    self.w.hide(REPLY);
                    self.w.hide(REPLY_SEND);
                }
                if d.options.is_empty() {
                    self.w.hide(CHOICES);
                    self.w.hide(RESPOND);
                } else {
                    self.w.place(CHOICES, left, bottom - 28, measure - 95, 210);
                    self.w
                        .place(RESPOND, left + measure - 89, bottom - 28, 89, 27);
                    bottom -= 32;
                }
                self.w.place(REQUEST, left, bottom - 43, measure, 41);
                bottom -= 48;
            } else {
                for id in [REQUEST, CHOICES, RESPOND, REPLY, REPLY_SEND] {
                    self.w.hide(id);
                }
            }
            self.w
                .place(TRANSCRIPT, left, 78, measure, (bottom - 83).max(24));
        } else {
            for id in [
                TRANSCRIPT,
                COMPOSE,
                SEND,
                ATTACH,
                SETTINGS,
                TOOLS,
                STOP,
                STEER,
                INPUT_LABEL,
                ATTACHMENTS,
                SUGGEST,
                REQUEST,
                CHOICES,
                RESPOND,
                REPLY,
                REPLY_SEND,
                RECOVER,
            ] {
                self.w.hide(id);
            }
        }
        if inspect {
            let bx = if narrow { x } else { right - iw };
            let bw = right - bx;
            let y = if narrow { 82 } else { 14 };
            self.w.place(INSPECT_LABEL, bx, y, bw, 21);
            self.w.place(SECTION, bx, y + 27, bw, 165);
            self.w.place(ITEMS, bx, y + 60, bw, 260);
            let patches = self.cached.get(&FILES).is_some_and(|p| !p.is_empty());
            let top = if patches {
                self.w.place(FILES, bx, y + 93, bw, 220);
                y + 128
            } else {
                self.w.hide(FILES);
                y + 94
            };
            self.w
                .place(DETAIL, bx, top, bw, (foot - top - 129).max(80));
            self.w.place(JUMP, bx, foot - 128, bw - 83, 26);
            self.w.place(TASK, right - 78, foot - 128, 78, 26);
            self.w.place(WORKER, bx, foot - 90, bw, 55);
            self.w.place(BUILDS, bx, foot - 29, 96, 28);
            if self
                .state
                .worker
                .as_ref()
                .is_some_and(|w| w.upgrade_available)
            {
                self.w.place(UPGRADE, bx + 102, foot - 29, bw - 102, 28);
            } else {
                self.w.hide(UPGRADE);
            }
        } else {
            for id in [
                INSPECT_LABEL,
                SECTION,
                ITEMS,
                FILES,
                DETAIL,
                JUMP,
                TASK,
                WORKER,
                BUILDS,
                UPGRADE,
            ] {
                self.w.hide(id);
            }
        }
    }
}
