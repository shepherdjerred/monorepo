//! Read the focused composer’s IME state from its XAML dispatcher thread.
use std::ffi::c_void;
use windows::{
    Win32::UI::TextServices::{ITfContextComposition, ITfThreadMgr},
    core::{HRESULT, Interface, Result},
};
use windows_sys::Win32::{
    System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    UI::Input::{
        Ime::{GCS_COMPSTR, ImmGetCompositionStringW, ImmGetContext, ImmReleaseContext},
        KeyboardAndMouse::GetFocus,
    },
};

#[expect(
    unsafe_code,
    reason = "query the live text-services thread and balance the focused HWND’s IME context"
)]
pub(super) fn ime_is_composing() -> bool {
    if tsf_has_composition().unwrap_or(false) {
        return true;
    }
    // SAFETY: The routed key callback runs on the thread that owns this HWND.
    // No composition buffer is supplied, and we release the borrowed context.
    unsafe {
        let hwnd = GetFocus();
        if hwnd.is_null() {
            return false;
        }
        let context = ImmGetContext(hwnd);
        if context.is_null() {
            return false;
        }
        let bytes = ImmGetCompositionStringW(context, GCS_COMPSTR, std::ptr::null_mut(), 0);
        ImmReleaseContext(hwnd, context);
        bytes > 0
    }
}

#[expect(
    unsafe_code,
    reason = "call the documented TSF entry point and its COM interfaces on their owning thread"
)]
fn tsf_has_composition() -> Result<bool> {
    // SAFETY: The loaded system DLL is owned by the active text input stack.
    // The export uses the documented TF_GetThreadMgr ABI. Its successful
    // non-null output transfers a COM reference to the Rust projection.
    unsafe {
        let module = GetModuleHandleW(windows_sys::w!("msctf.dll"));
        if module.is_null() {
            return Ok(false);
        }
        let Some(entry) = GetProcAddress(module, c"TF_GetThreadMgr".as_ptr().cast()) else {
            return Ok(false);
        };
        let get_manager = std::mem::transmute::<
            unsafe extern "system" fn() -> isize,
            unsafe extern "system" fn(*mut *mut c_void) -> HRESULT,
        >(entry);
        let mut thread = std::ptr::null_mut();
        get_manager(&mut thread).ok()?;
        if thread.is_null() {
            return Ok(false);
        }
        let manager = ITfThreadMgr::from_raw(thread);
        let context = manager.GetFocus()?.GetTop()?;
        let compositions = context
            .cast::<ITfContextComposition>()?
            .EnumCompositions()?;
        let mut fetched = 0;
        compositions.Next(&mut [None], &mut fetched)?;
        Ok(fetched > 0)
    }
}
