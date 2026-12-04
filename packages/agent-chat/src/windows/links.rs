//! Explicitly activated web links in the native transcript. Retain the parsed
//! destination displayed at click time, even when another stream update follows.
use super::{
    id,
    native::{Window, wide},
};
use std::{cell::RefCell, ops::Range, ptr::null};
use url::Url;
use windows::Win32::UI::Controls::RichEdit::{CFE_LINK, CFM_LINK, CHARFORMATW, EM_SETCHARFORMAT};
use windows_sys::Win32::{
    Foundation::HWND,
    UI::{Controls::EM_SETSEL, Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

#[derive(Clone, Debug, PartialEq)]
pub(super) struct WebLink(Url);
impl WebLink {
    pub(super) fn parse(value: &str) -> Option<Self> {
        if value.contains(char::is_control) || value.contains('\\') {
            return None;
        }
        let (scheme, _) = value.split_once("://")?;
        if !scheme.eq_ignore_ascii_case("https") && !scheme.eq_ignore_ascii_case("http") {
            return None;
        }
        let url = Url::parse(value).ok()?;
        url.has_host().then_some(Self(url))
    }
    #[expect(
        unsafe_code,
        reason = "dispatch a validated HTTP(S) URL to its registered browser"
    )]
    pub(super) fn open(&self, owner: HWND) -> Result<(), String> {
        // SAFETY: the canonical URL is HTTP(S) with a host; the terminated
        // string lives throughout ShellExecuteW and no arguments are supplied.
        let result = unsafe {
            ShellExecuteW(
                owner,
                wide("open").as_ptr(),
                wide(self.0.as_str()).as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        } as isize;
        if result > 32 {
            Ok(())
        } else {
            Err(format!("Windows could not open the web link ({result})."))
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct LinkSpan {
    pub(super) range: Range<usize>,
    pub(super) target: WebLink,
}

thread_local! {
    static DISPLAYED: RefCell<Vec<LinkSpan>> = const { RefCell::new(Vec::new()) };
}
pub(super) fn at(offset: usize) -> Option<WebLink> {
    DISPLAYED.with_borrow(|links| {
        links
            .iter()
            .find(|s| s.range.contains(&offset))
            .map(|s| s.target.clone())
    })
}
pub(super) fn changed(links: &[LinkSpan]) -> bool {
    DISPLAYED.with_borrow(|previous| previous.as_slice() != links)
}
pub(super) fn reset() {
    DISPLAYED.with_borrow_mut(Vec::clear);
}
pub(super) fn publish(window: &Window, links: Vec<LinkSpan>, changed_from: usize, end: usize) {
    fn mark(w: &Window, range: &Range<usize>, enabled: bool) {
        if range.is_empty() {
            return;
        }
        let style = CHARFORMATW {
            cbSize: size_of::<CHARFORMATW>() as u32,
            dwMask: CFM_LINK,
            dwEffects: if enabled {
                CFE_LINK
            } else {
                Default::default()
            },
            ..Default::default()
        };
        w.send(id::TRANSCRIPT, EM_SETSEL, range.start, range.end as isize);
        w.send(
            id::TRANSCRIPT,
            EM_SETCHARFORMAT,
            1,
            (&raw const style) as isize,
        );
    }
    DISPLAYED.with_borrow_mut(|old| {
        // The inserted suffix can inherit CFE_LINK from the preceding character.
        mark(window, &(changed_from..end), false);
        for removed in old.iter().filter(|s| !links.contains(s)) {
            mark(
                window,
                &(removed.range.start..removed.range.end.min(end)),
                false,
            );
        }
        for link in &links {
            if link.range.end > changed_from || !old.contains(link) {
                mark(window, &link.range, true);
            }
        }
        *old = links;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::windows::native::{Event, next};
    use windows::Win32::{
        Foundation::HWND as Handle,
        UI::Controls::{
            NMHDR,
            RichEdit::{CHARFORMATW, CHARRANGE, EM_GETCHARFORMAT, EN_LINK, ENLINK},
        },
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ES_MULTILINE, SendMessageW, WM_LBUTTONUP, WM_NOTIFY,
    };

    #[test]
    #[expect(
        unsafe_code,
        reason = "deliver a typed RichEdit notification to the test window"
    )]
    fn native_link_format_and_activation_use_the_displayed_destination() -> Result<(), String> {
        let mut w = Window::new()?;
        w.create(
            id::TRANSCRIPT,
            "RICHEDIT50W",
            "",
            ES_MULTILINE as u32,
            false,
        )?;
        w.set(id::TRANSCRIPT, "Read the guide");
        let link = WebLink::parse("https://example.org/guide").ok_or("invalid fixture link")?;
        publish(
            &w,
            vec![LinkSpan {
                range: 9..14,
                target: link.clone(),
            }],
            0,
            14,
        );
        w.send(id::TRANSCRIPT, EM_SETSEL, 10, 11);
        let mut format = CHARFORMATW {
            cbSize: size_of::<CHARFORMATW>() as u32,
            ..Default::default()
        };
        w.send(
            id::TRANSCRIPT,
            EM_GETCHARFORMAT,
            1,
            (&raw mut format) as isize,
        );
        let effects = format.dwEffects;
        assert!(effects.contains(CFE_LINK));
        let event = ENLINK {
            nmhdr: NMHDR {
                hwndFrom: Handle(w.handle(id::TRANSCRIPT)),
                idFrom: usize::from(id::TRANSCRIPT),
                code: EN_LINK,
            },
            msg: WM_LBUTTONUP,
            chrg: CHARRANGE {
                cpMin: 9,
                cpMax: 14,
            },
            ..Default::default()
        };
        // SAFETY: the live GUI window receives an actual ENLINK record synchronously.
        unsafe {
            SendMessageW(
                w.hwnd,
                WM_NOTIFY,
                usize::from(id::TRANSCRIPT),
                (&raw const event) as isize,
            )
        };
        let opened = std::iter::from_fn(next).find_map(|event| match event {
            Event::OpenLink(target) => Some(target),
            _ => None,
        });
        assert_eq!(opened, Some(link));
        publish(&w, vec![], 14, 14);
        assert!(at(10).is_none());
        w.shutdown();
        Ok(())
    }

    #[test]
    fn clickable_addresses_require_an_absolute_http_or_https_host() {
        for address in ["http://example.org/a", "HTTPS://example.org/#section"] {
            assert!(WebLink::parse(address).is_some());
        }
        for address in [
            "file:///C:/a",
            "ms-settings:about",
            "javascript:void(0)",
            "mailto:someone@example.org",
            "//example.org",
            "https://",
            "https:\\example.org",
            "https://example.org/\0tail",
        ] {
            assert!(WebLink::parse(address).is_none());
        }
    }
}
