//! Copy clipboard-owned native images before returning control to their owner.
#![expect(unsafe_code, reason = "Windows clipboard and GDI handle lifetimes")]
use agent_chat_protocol::MAX_ATTACHMENT_BYTES;
use std::{mem::size_of, ptr};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Gdi::*,
    System::{DataExchange::*, Memory::*},
};

// Standard CF_BITMAP from WinUser.h. Windows can synthesize it from a DIB.
const BITMAP_FORMAT: u32 = 2;
#[cfg(feature = "winui")]
const UNICODE_TEXT: u32 = 13;

struct Clipboard;
impl Drop for Clipboard {
    fn drop(&mut self) {
        // SAFETY: the guard is created only after OpenClipboard succeeds.
        unsafe { CloseClipboard() };
    }
}

#[cfg(feature = "winui")]
pub(crate) fn has_image() -> bool {
    // SAFETY: format queries only inspect the public list of clipboard formats.
    unsafe {
        let png = RegisterClipboardFormatW(windows_sys::w!("PNG"));
        IsClipboardFormatAvailable(png) != 0 || IsClipboardFormatAvailable(BITMAP_FORMAT) != 0
    }
}

#[cfg(feature = "winui")]
pub(crate) fn copy_text(owner: HWND, text: &str) -> Result<(), String> {
    let text: Vec<_> = text.encode_utf16().chain([0]).collect();
    // SAFETY: the calling window owns the clipboard once this call succeeds.
    if unsafe { OpenClipboard(owner) } == 0 {
        return Err("Another application is using the clipboard.".into());
    }
    let _clipboard = Clipboard;
    // SAFETY: allocation uses the exact number of bytes copied and remains local
    // until the successful call to SetClipboardData transfers ownership.
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, text.len() * size_of::<u16>());
        if memory.is_null() {
            return Err("Cannot allocate clipboard text.".into());
        }
        let target = GlobalLock(memory).cast::<u16>();
        if target.is_null() {
            windows_sys::Win32::Foundation::GlobalFree(memory);
            return Err("Cannot access clipboard text.".into());
        }
        std::ptr::copy_nonoverlapping(text.as_ptr(), target, text.len());
        GlobalUnlock(memory);
        if EmptyClipboard() == 0 || SetClipboardData(UNICODE_TEXT, memory).is_null() {
            windows_sys::Win32::Foundation::GlobalFree(memory);
            return Err("Cannot copy text to the clipboard.".into());
        }
    }
    Ok(())
}

pub(crate) fn pasted_image(owner: HWND) -> Result<Option<Vec<u8>>, String> {
    // SAFETY: OS string literal is terminated; owner is the calling UI window.
    let png = unsafe { RegisterClipboardFormatW(windows_sys::w!("PNG")) };
    // SAFETY: format queries only inspect the current clipboard.
    if unsafe {
        IsClipboardFormatAvailable(png) == 0 && IsClipboardFormatAvailable(BITMAP_FORMAT) == 0
    } {
        return Ok(None);
    }
    // SAFETY: called synchronously on the owning window thread.
    if unsafe { OpenClipboard(owner) } == 0 {
        return Err("Another application is using the clipboard.".into());
    }
    let _guard = Clipboard;
    // SAFETY: a PNG registered by the clipboard convention is an HGLOBAL.
    let data = unsafe { GetClipboardData(png) };
    if !data.is_null() {
        // SAFETY: the clipboard still owns the live HGLOBAL.
        let size = unsafe { GlobalSize(data) };
        if size > MAX_ATTACHMENT_BYTES {
            return Err("Clipboard image exceeds the 16 MiB attachment limit.".into());
        }
        // SAFETY: a successful lock provides size readable bytes until unlock.
        let address = unsafe { GlobalLock(data) };
        if address.is_null() {
            return Err("Cannot read the clipboard image.".into());
        }
        // SAFETY: copy while both clipboard ownership and global lock are held.
        let bytes = unsafe { std::slice::from_raw_parts(address.cast::<u8>(), size) }.to_vec();
        // SAFETY: paired with the successful GlobalLock above.
        unsafe { GlobalUnlock(data) };
        return Ok(Some(bytes));
    }
    // SAFETY: CF_BITMAP provides a clipboard-owned HBITMAP through CloseClipboard.
    let bitmap = unsafe { GetClipboardData(BITMAP_FORMAT) };
    if bitmap.is_null() {
        return Ok(None);
    }
    let mut shape = BITMAP::default();
    // SAFETY: the destination has the declared BITMAP layout and size.
    if unsafe {
        GetObjectW(
            bitmap,
            size_of::<BITMAP>() as i32,
            ptr::from_mut(&mut shape).cast(),
        )
    } == 0
    {
        return Err("Cannot read clipboard bitmap dimensions.".into());
    }
    let (width, height) = (shape.bmWidth, shape.bmHeight);
    // Bound the temporary decoded bitmap independently of the encoded file.
    let size = usize::try_from(width)
        .ok()
        .zip(usize::try_from(height).ok())
        .and_then(|(w, h)| w.checked_mul(h))
        .and_then(|pixels| pixels.checked_mul(4))
        .filter(|bytes| (1..=128 * 1024 * 1024).contains(bytes))
        .ok_or("The clipboard bitmap is too large to convert.")?;
    let mut pixels = vec![0u8; size];
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: owner is a live HWND. Release the DC before reporting any errors.
    let dc = unsafe { GetDC(owner) };
    if dc.is_null() {
        return Err("Cannot open a drawing context for the image.".into());
    }
    // SAFETY: 32-bit scanlines have exactly width * 4 bytes, allocated above.
    let rows = unsafe {
        GetDIBits(
            dc,
            bitmap,
            0,
            height as u32,
            pixels.as_mut_ptr().cast(),
            &mut info,
            DIB_RGB_COLORS,
        )
    };
    // SAFETY: matches the HWND used to acquire dc.
    unsafe { ReleaseDC(owner, dc) };
    if rows != height {
        return Err("Cannot read every clipboard image row.".into());
    }
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer
        .write_image_data(&pixels)
        .map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err("Clipboard image exceeds the 16 MiB attachment limit.".into());
    }
    Ok(Some(bytes))
}
