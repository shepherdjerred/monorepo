//! Persist normal bounds in WINDOWPLACEMENT workspace coordinates. This keeps
//! a top/left taskbar from shifting the window each time it is reopened.
use std::{fs, io::ErrorKind, path::Path};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect},
    UI::{
        HiDpi::GetDpiForWindow,
        WindowsAndMessaging::{
            GetWindowPlacement, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SW_SHOWNORMAL,
            SetWindowPlacement, WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
        },
    },
};

#[derive(Serialize, Deserialize, PartialEq, Debug)]
struct Frame {
    normal: [i32; 4],
    maximized: bool,
}

impl Frame {
    fn capture(placement: &WINDOWPLACEMENT) -> Self {
        let r = placement.rcNormalPosition;
        Self {
            normal: [r.left, r.top, r.right, r.bottom],
            maximized: placement.showCmd == SW_SHOWMAXIMIZED as u32
                || (placement.showCmd == SW_SHOWMINIMIZED as u32
                    && placement.flags & WPF_RESTORETOMAXIMIZED != 0),
        }
    }
    fn rect(&self) -> Result<RECT, String> {
        let [left, top, right, bottom] = self.normal;
        if right <= left || bottom <= top {
            return Err("Saved window bounds are empty.".into());
        }
        Ok(RECT {
            left,
            top,
            right,
            bottom,
        })
    }
}

fn fit(r: RECT, monitor: &MONITORINFO) -> RECT {
    // GetMonitorInfo returns screen coordinates. For SetWindowPlacement, the
    // work area's origin is the monitor origin (excluding app bars).
    fn axis(start: i32, end: i32, origin: i32, work_start: i32, work_end: i32) -> (i32, i32) {
        let available = work_end.saturating_sub(work_start);
        let length = end.saturating_sub(start).min(available);
        let aligned = start.clamp(origin, origin.saturating_add(available - length));
        (aligned, aligned.saturating_add(length))
    }
    let m = monitor.rcMonitor;
    let work = monitor.rcWork;
    let (left, right) = axis(r.left, r.right, m.left, work.left, work.right);
    let (top, bottom) = axis(r.top, r.bottom, m.top, work.top, work.bottom);
    RECT {
        left,
        top,
        right,
        bottom,
    }
}

#[expect(
    unsafe_code,
    reason = "read the owned GUI window's normal and maximized placement"
)]
pub(super) fn save(window: HWND, path: &Path) -> Result<(), String> {
    let mut data = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    // SAFETY: the main-thread HWND is live; data is writable and sized for Win32.
    if unsafe { GetWindowPlacement(window, &mut data) } == 0 {
        return Err(super::native::last_error());
    }
    let directory = path.parent().ok_or("Window placement has no directory.")?;
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(directory).map_err(|e| e.to_string())?;
    serde_json::to_writer(temp.as_file_mut(), &Frame::capture(&data)).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

#[expect(
    unsafe_code,
    reason = "restore the main window on a currently available display"
)]
pub(super) fn restore(window: HWND, path: &Path) -> Result<(), String> {
    let frame: Frame = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            let mut initial = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            // SAFETY: read the live window's system-assigned origin and its monitor's DPI.
            let dpi = unsafe {
                if GetWindowPlacement(window, &mut initial) == 0 {
                    return Err(super::native::last_error());
                }
                GetDpiForWindow(window).max(96) as i32
            };
            let r = initial.rcNormalPosition;
            Frame {
                normal: [
                    r.left,
                    r.top,
                    r.left + 1180 * dpi / 96,
                    r.top + 790 * dpi / 96,
                ],
                maximized: false,
            }
        }
        Err(e) => return Err(e.to_string()),
    };
    let rect = frame.rect()?;
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: rect and info remain live for the synchronous monitor query.
    unsafe {
        let monitor = MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST);
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return Err(super::native::last_error());
        }
    }
    let placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        showCmd: if frame.maximized {
            SW_SHOWMAXIMIZED
        } else {
            SW_SHOWNORMAL
        } as u32,
        ptMinPosition: POINT { x: -1, y: -1 },
        ptMaxPosition: POINT { x: -1, y: -1 },
        rcNormalPosition: fit(rect, &info),
        ..Default::default()
    };
    // SAFETY: placement supplies valid normal workspace bounds for this live HWND.
    if unsafe { SetWindowPlacement(window, &placement) } == 0 {
        return Err(super::native::last_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::windows::native::Window;

    #[test]
    fn native_frame_round_trip_and_disconnected_monitor() -> Result<(), String> {
        let window = Window::new()?;
        let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
        let path = folder.path().join("placement.json");
        restore(window.hwnd, &path)?;
        save(window.hwnd, &path)?;
        let load = || -> Result<Frame, String> {
            serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())
        };
        let initial = load()?;
        let [left, top, right, bottom] = initial.normal;
        let expected = Frame {
            normal: [left + 16, top + 12, right - 18, bottom - 14],
            maximized: true,
        };
        fs::write(
            &path,
            serde_json::to_vec(&expected).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        restore(window.hwnd, &path)?;
        save(window.hwnd, &path)?;
        assert_eq!(load()?, expected);
        let absent = Frame {
            normal: [100_000, 100_000, 101_000, 100_750],
            maximized: false,
        };
        fs::write(
            &path,
            serde_json::to_vec(&absent).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        restore(window.hwnd, &path)?;
        save(window.hwnd, &path)?;
        let returned = load()?;
        assert!(!returned.maximized);
        assert!(returned.normal[0] < 100_000 && returned.normal[1] < 100_000);
        window.shutdown();
        Ok(())
    }
}
