//! Standard Windows dialog templates. The system handles labels, tab order,
//! default buttons, mnemonics, high contrast and screen-reader accessibility.
#![expect(
    unsafe_code,
    reason = "native Win32 modal dialog callback and Shell COM interface"
)]
use super::native::{read, set, wide};
use ::windows::Win32::{
    Foundation::{ERROR_CANCELLED, HWND as Owner},
    System::Com::*,
    UI::Shell::*,
};
use std::{cell::RefCell, path::PathBuf, ptr::null};
use windows_sys::Win32::{
    Foundation::*, System::LibraryLoader::GetModuleHandleW, UI::WindowsAndMessaging::*,
};

pub(crate) enum Field {
    Text(String),
    Secret,
    Multiline(String),
    Choice(Vec<String>, usize),
    DependentChoice {
        source: usize,
        options: Vec<Vec<String>>,
    },
    Display(String),
}
pub(crate) struct Form<'a> {
    title: &'a str,
    ok: &'a str,
    fields: Vec<(&'a str, Field)>,
}
pub(crate) struct Values {
    pub text: Vec<String>,
    pub index: Vec<Option<usize>>,
}
impl<'a> Form<'a> {
    pub(crate) fn new(title: &'a str, ok: &'a str, fields: Vec<(&'a str, Field)>) -> Self {
        Self { title, ok, fields }
    }
    pub(crate) fn show(&self, owner: HWND) -> Option<Values> {
        let mut body = Template::default();
        let mut top = 11;
        for (i, (label, field)) in self.fields.iter().enumerate() {
            let id = 300 + i as u16;
            body.control(
                0x82,
                0xffff,
                label,
                9,
                top,
                270,
                11,
                WS_CHILD | WS_VISIBLE,
                0,
            );
            top += 13;
            let lines = matches!(field, Field::Multiline(_) | Field::Display(_));
            let height = if lines { 54 } else { 16 };
            match field {
                Field::Choice(..) | Field::DependentChoice { .. } => body.control(
                    0x85,
                    id,
                    "",
                    9,
                    top,
                    270,
                    110,
                    WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST as u32,
                    0,
                ),
                _ => {
                    let mut style = WS_CHILD | WS_VISIBLE | WS_TABSTOP;
                    if lines {
                        style |= ES_MULTILINE as u32
                            | ES_AUTOVSCROLL as u32
                            | WS_VSCROLL
                            | ES_WANTRETURN as u32;
                    } else {
                        style |= ES_AUTOHSCROLL as u32;
                    }
                    if matches!(field, Field::Secret) {
                        style |= ES_PASSWORD as u32;
                    }
                    if matches!(field, Field::Display(_)) {
                        style |= ES_READONLY as u32;
                    }
                    body.control(0x81, id, "", 9, top, 270, height, style, WS_EX_CLIENTEDGE);
                }
            }
            top += height + 8;
        }
        body.control(
            0x80,
            IDOK as u16,
            self.ok,
            131,
            top,
            71,
            17,
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON as u32,
            0,
        );
        body.control(
            0x80,
            IDCANCEL as u16,
            "Cancel",
            208,
            top,
            71,
            17,
            WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            0,
        );
        let mut template = Template::default();
        template.dword(
            WS_POPUP
                | WS_CAPTION
                | WS_SYSMENU
                | DS_MODALFRAME as u32
                | DS_SETFONT as u32
                | DS_CENTER as u32,
        );
        template.dword(0);
        template.word((self.fields.len() * 2 + 2) as u16);
        for n in [0, 0, 288, top + 25] {
            template.word(n);
        }
        template.word(0);
        template.word(0);
        template.string(self.title);
        template.word(9);
        template.string("Segoe UI");
        template.align();
        template.0.extend(body.0);
        let words = template.aligned_words();
        let data = FormData {
            fields: &self.fields,
            values: RefCell::new(None),
        };
        // SAFETY: the template is DWORD aligned, the field buffers and data outlive this
        // synchronous dialog, and the callback retrieves the same pointer only while it is open.
        let result = unsafe {
            DialogBoxIndirectParamW(
                GetModuleHandleW(null()),
                words.as_ptr().cast(),
                owner,
                Some(dialog_proc),
                (&raw const data) as isize,
            )
        };
        if result == IDOK as isize {
            data.values.into_inner()
        } else {
            None
        }
    }
}
#[derive(Default)]
struct Template(Vec<u16>);
impl Template {
    fn word(&mut self, n: u16) {
        self.0.push(n);
    }
    fn dword(&mut self, n: u32) {
        self.0.extend([n as u16, (n >> 16) as u16]);
    }
    fn string(&mut self, s: &str) {
        self.0.extend(wide(s));
    }
    fn align(&mut self) {
        if !self.0.len().is_multiple_of(2) {
            self.word(0);
        }
    }
    #[expect(
        clippy::too_many_arguments,
        reason = "matches Windows DLGITEMTEMPLATE fields"
    )]
    fn control(
        &mut self,
        class: u16,
        id: u16,
        label: &str,
        x: u16,
        y: u16,
        w: u16,
        h: u16,
        style: u32,
        ex: u32,
    ) {
        self.align();
        self.dword(style);
        self.dword(ex);
        self.0.extend([x, y, w, h, id, 0xffff, class]);
        self.string(label);
        self.word(0);
    }
    fn aligned_words(mut self) -> Vec<u32> {
        self.align();
        self.0
            .as_chunks::<2>()
            .0
            .iter()
            .map(|x| u32::from(x[0]) | (u32::from(x[1]) << 16))
            .collect()
    }
}
struct FormData<'a> {
    fields: &'a [(&'a str, Field)],
    values: RefCell<Option<Values>>,
}
fn refresh_dependents(hwnd: HWND, data: &FormData<'_>, changed: Option<usize>) {
    for (i, (_, field)) in data.fields.iter().enumerate() {
        let Field::DependentChoice { source, options } = field else {
            continue;
        };
        if changed.is_some_and(|s| s != *source) {
            continue;
        }
        // SAFETY: these IDs refer to combo boxes of this live modal form. Strings are copied synchronously.
        unsafe {
            let selector = GetDlgItem(hwnd, 300 + *source as i32);
            let index = usize::try_from(SendMessageW(selector, CB_GETCURSEL, 0, 0)).ok();
            let ctrl = GetDlgItem(hwnd, 300 + i as i32);
            SendMessageW(ctrl, CB_RESETCONTENT, 0, 0);
            SendMessageW(
                ctrl,
                CB_ADDSTRING,
                0,
                wide("Provider default").as_ptr() as isize,
            );
            if let Some(items) = index.and_then(|n| options.get(n)) {
                for s in items {
                    SendMessageW(ctrl, CB_ADDSTRING, 0, wide(s).as_ptr() as isize);
                }
            }
            SendMessageW(ctrl, CB_SETCURSEL, 0, 0);
        }
    }
}
unsafe extern "system" fn dialog_proc(hwnd: HWND, msg: u32, w: usize, l: isize) -> isize {
    // SAFETY: WM_INITDIALOG receives the live FormData pointer; the dialog manager owns
    // each control and serializes its window messages on the creating thread.
    unsafe {
        match msg {
            WM_INITDIALOG => {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, l);
                let data = &*(l as *const FormData<'_>);
                for (i, (_, field)) in data.fields.iter().enumerate() {
                    let ctrl = GetDlgItem(hwnd, 300 + i as i32);
                    match field {
                        Field::Text(v) | Field::Multiline(v) | Field::Display(v) => set(ctrl, v),
                        Field::Choice(items, index) => {
                            for name in items {
                                SendMessageW(ctrl, CB_ADDSTRING, 0, wide(name).as_ptr() as isize);
                            }
                            SendMessageW(ctrl, CB_SETCURSEL, *index, 0);
                        }
                        Field::Secret | Field::DependentChoice { .. } => {}
                    }
                }
                refresh_dependents(hwnd, data, None);
                1
            }
            WM_COMMAND if w >> 16 == CBN_SELCHANGE as usize && w as u16 >= 300 => {
                let p = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const FormData<'_>;
                if let Some(data) = p.as_ref() {
                    refresh_dependents(hwnd, data, Some(usize::from(w as u16 - 300)));
                }
                1
            }
            WM_COMMAND if w as u16 == IDOK as u16 => {
                let p = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const FormData<'_>;
                if p.is_null() {
                    return 0;
                }
                let data = &*p;
                let mut answer = Values {
                    text: Vec::new(),
                    index: Vec::new(),
                };
                for (i, (_, field)) in data.fields.iter().enumerate() {
                    let ctrl = GetDlgItem(hwnd, 300 + i as i32);
                    answer.text.push(read(ctrl));
                    answer.index.push(
                        if matches!(field, Field::Choice(..) | Field::DependentChoice { .. }) {
                            usize::try_from(SendMessageW(ctrl, CB_GETCURSEL, 0, 0)).ok()
                        } else {
                            None
                        },
                    );
                }
                data.values.replace(Some(answer));
                EndDialog(hwnd, IDOK as isize);
                1
            }
            WM_CLOSE => {
                EndDialog(hwnd, IDCANCEL as isize);
                1
            }
            WM_COMMAND if w as u16 == IDCANCEL as u16 => {
                EndDialog(hwnd, IDCANCEL as isize);
                1
            }
            _ => 0,
        }
    }
}
pub(super) struct Apartment;
impl Apartment {
    pub(super) fn open() -> Result<Self, String> {
        // SAFETY: this is the new GUI thread's COM apartment; successful S_OK and S_FALSE calls are balanced.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }
            .ok()
            .map(|_| Self)
            .map_err(|e| e.to_string())
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: drops on the same thread that initialized this apartment.
        unsafe {
            CoUninitialize();
        }
    }
}
pub(crate) fn pick(owner: HWND, folder: bool) -> Result<Option<PathBuf>, String> {
    use std::os::windows::ffi::OsStringExt;
    // SAFETY: COM is initialized on this UI thread. The file dialog returns a CoTaskMem path, copied and freed exactly once.
    unsafe {
        let file: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| e.to_string())?;
        let mut flags = file.GetOptions().map_err(|e| e.to_string())?
            | FOS_FORCEFILESYSTEM
            | FOS_NOCHANGEDIR
            | FOS_PATHMUSTEXIST;
        flags |= if folder {
            FOS_PICKFOLDERS
        } else {
            FOS_FILEMUSTEXIST
        };
        file.SetOptions(flags).map_err(|e| e.to_string())?;
        if let Err(e) = file.Show(Some(Owner(owner))) {
            if e.code() == ::windows::core::HRESULT::from_win32(ERROR_CANCELLED.0) {
                return Ok(None);
            }
            return Err(e.to_string());
        }
        let item = file.GetResult().map_err(|e| e.to_string())?;
        let name = item
            .GetDisplayName(SIGDN_FILESYSPATH)
            .map_err(|e| e.to_string())?;
        let path = std::ffi::OsString::from_wide(name.as_wide());
        CoTaskMemFree(Some(name.as_ptr().cast()));
        Ok(Some(path.into()))
    }
}
