//! RichEdit stores character positions in UTF-16, independent of wrapped display lines.
use super::{id, native::Window};
use agent_chat_client::ReadingPosition;
use agent_chat_protocol::{ActivityItem, ChatState, Role};
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use windows_sys::Win32::UI::{Controls::*, WindowsAndMessaging::*};
#[path = "markdown_cache.rs"]
mod markdown_cache;
pub(super) fn at_event(sequence: u64) -> ReadingPosition {
    ReadingPosition::Event {
        sequence,
        utf16_offset: 0,
        vertical_offset: 0.,
    }
}
pub(super) fn ready(at: &ReadingPosition, sequence: u64) -> bool {
    match at {
        ReadingPosition::Latest => true,
        ReadingPosition::Event { sequence: s, .. } => *s <= sequence,
    }
}
#[derive(Clone, Copy, PartialEq, Eq, Default)]
struct Style {
    bold: bool,
    italic: bool,
    code: bool,
}
#[derive(Default)]
struct Content {
    text: String,
    len: usize,
    spans: Vec<(usize, usize, Style)>,
    links: Vec<super::links::LinkSpan>,
}
impl Content {
    fn push(&mut self, s: &str, style: Style) {
        let s = s.replace("\r\n", "\r").replace('\n', "\r");
        let from = self.len;
        self.text.push_str(&s);
        self.len += s.encode_utf16().count();
        if style != Style::default() && self.len > from {
            self.spans.push((from, self.len, style));
        }
    }
    fn body(&mut self, s: &str) {
        self.push(s, Style::default());
    }
    fn markdown(&mut self, s: &str) {
        let mut bold = 0u32;
        let mut italic = 0u32;
        let mut code = 0u32;
        let mut dest = None;
        for e in Parser::new(s) {
            let st = Style {
                bold: bold > 0,
                italic: italic > 0,
                code: code > 0,
            };
            match e {
                Event::Start(Tag::Strong | Tag::Heading { .. }) => bold += 1,
                Event::End(TagEnd::Strong) => bold = bold.saturating_sub(1),
                Event::End(TagEnd::Heading(_)) => {
                    bold = bold.saturating_sub(1);
                    self.body("\r");
                }
                Event::Start(Tag::Emphasis) => italic += 1,
                Event::End(TagEnd::Emphasis) => italic = italic.saturating_sub(1),
                Event::Start(Tag::CodeBlock(_)) => code += 1,
                Event::End(TagEnd::CodeBlock) => {
                    code = code.saturating_sub(1);
                    self.body("\r");
                }
                Event::Code(t) => self.push(&t, Style { code: true, ..st }),
                Event::Text(t) | Event::Html(t) | Event::InlineHtml(t) => self.push(&t, st),
                Event::Start(Tag::Item) => self.body("• "),
                Event::End(TagEnd::Paragraph | TagEnd::Item)
                | Event::HardBreak
                | Event::SoftBreak => self.body("\r"),
                Event::Start(Tag::Link { dest_url, .. }) => {
                    dest = Some((self.len, dest_url.into_string()))
                }
                Event::End(TagEnd::Link) => {
                    if let Some((start, link)) = dest.take() {
                        self.body(&format!(" ({link}"));
                        if let Some(target) = super::links::WebLink::parse(&link) {
                            self.links.push(super::links::LinkSpan {
                                range: start..self.len,
                                target,
                            });
                        }
                        self.body(")");
                    }
                }
                Event::Rule => self.body("────────\r"),
                _ => {}
            }
        }
    }
}
#[derive(Default)]
pub(super) struct Transcript {
    markdown: markdown_cache::AssistantRows,
    expanded: std::collections::BTreeSet<u64>,
    agent: String,
    version: Option<u64>,
    text: String,
    rows: Vec<(u64, usize)>,
    length: usize,
}
impl Transcript {
    pub(super) fn clear(&mut self, w: &Window) {
        super::native::set(w.handle(id::TRANSCRIPT), "");
        super::links::reset();
        *self = Self::default();
    }
    pub(super) fn toggle(&mut self, seq: u64) {
        if !self.expanded.remove(&seq) {
            self.expanded.insert(seq);
        }
        self.version = None;
    }
    pub(super) fn selected(&self, w: &Window) -> Option<u64> {
        self.anchor(selection(w).0).map(|x| x.0)
    }
    fn anchor(&self, n: usize) -> Option<(u64, usize)> {
        self.rows
            .iter()
            .rev()
            .find(|(_, i)| *i <= n)
            .map(|(seq, i)| (*seq, n - *i))
    }
    pub(super) fn reading(&self, w: &Window) -> ReadingPosition {
        if self.rows.is_empty() || super::native::at_bottom(w.handle(id::TRANSCRIPT)) {
            return ReadingPosition::Latest;
        }
        let first = w.send(id::TRANSCRIPT, EM_GETFIRSTVISIBLELINE, 0, 0).max(0) as usize;
        let ch = w.send(id::TRANSCRIPT, EM_LINEINDEX, first, 0).max(0) as usize;
        self.anchor(ch)
            .map_or(ReadingPosition::Latest, |(sequence, utf16_offset)| {
                ReadingPosition::Event {
                    sequence,
                    utf16_offset,
                    vertical_offset: 0.,
                }
            })
    }
    pub(super) fn restore(&self, w: &Window, position: &ReadingPosition) {
        let index = match position {
            ReadingPosition::Latest => {
                w.send(id::TRANSCRIPT, WM_VSCROLL, SB_BOTTOM as usize, 0);
                return;
            }
            ReadingPosition::Event {
                sequence,
                utf16_offset,
                ..
            } => {
                let Some((_, start)) = self.rows.iter().find(|(seq, _)| seq >= sequence) else {
                    return;
                };
                start.saturating_add(*utf16_offset).min(self.length)
            }
        };
        let line = w.send(id::TRANSCRIPT, EM_LINEFROMCHAR, index, 0);
        let first = w.send(id::TRANSCRIPT, EM_GETFIRSTVISIBLELINE, 0, 0);
        w.send(id::TRANSCRIPT, EM_LINESCROLL, 0, line - first);
    }
    pub(super) fn present(&mut self, w: &Window, state: &ChatState, agent: &str) {
        if self.version.is_some_and(|version| state.sequence < version) {
            self.clear(w);
        }
        if self.version == Some(state.sequence) && self.agent == agent {
            return;
        }
        let reading = self.reading(w);
        let selection = selection(w);
        enum Row<'a> {
            Message(&'a agent_chat_protocol::Message, u64),
            Activity(&'a ActivityItem),
        }
        let mut rows = Vec::new();
        rows.extend(
            state.message_sequences.iter().copied().zip(
                state
                    .messages
                    .iter()
                    .zip(&state.message_revisions)
                    .map(|(message, &revision)| Row::Message(message, revision)),
            ),
        );
        rows.extend(
            state
                .activity_sequences
                .iter()
                .copied()
                .zip(state.activity.iter())
                .filter(|(_, a)| a.kind != agent_chat_protocol::ActivityKind::Mcp)
                .map(|(seq, a)| (seq, Row::Activity(a))),
        );
        rows.sort_by_key(|r| r.0);
        let mut c = Content::default();
        let mut anchors = Vec::new();
        for (seq, row) in rows {
            if !anchors.is_empty() {
                c.body("\r\r");
            }
            anchors.push((seq, c.len));
            match row {
                Row::Message(m, revision) => {
                    let label = if state.pending_sequence == Some(seq) {
                        state
                            .pending
                            .as_ref()
                            .map_or("Response requested", |r| r.kind.label())
                    } else {
                        match m.role {
                            Role::User => "You",
                            Role::Assistant => agent,
                            Role::Tool => "Tool",
                            Role::System => "Session",
                        }
                    };
                    c.push(
                        label,
                        Style {
                            bold: true,
                            ..Default::default()
                        },
                    );
                    c.body("\r");
                    if m.role == Role::Assistant {
                        c.append(self.markdown.get(seq, revision, &m.text));
                    } else {
                        c.body(&m.text);
                    }
                }
                Row::Activity(a) => {
                    if !a.body.is_empty() {
                        c.body(if self.expanded.contains(&seq) {
                            "▾ "
                        } else {
                            "▸ "
                        });
                    }
                    c.push(
                        &a.title,
                        Style {
                            bold: true,
                            ..Default::default()
                        },
                    );
                    if !a.status.is_empty() {
                        c.body(&format!("  ·  {}", a.status));
                    }
                    if self.expanded.contains(&seq) && !a.body.is_empty() {
                        c.body("\r");
                        c.body(&a.body);
                    }
                }
            }
        }
        if c.text != self.text || super::links::changed(&c.links) {
            w.send(id::TRANSCRIPT, WM_SETREDRAW, 0, 0);
            // Replace only the edited tail so streamed deltas preserve native selection and reading context.
            let prefix = self
                .text
                .chars()
                .zip(c.text.chars())
                .take_while(|(a, b)| a == b)
                .map(|(c, _)| c.len_utf8())
                .sum::<usize>();
            let changed = c.text[..prefix].encode_utf16().count();
            w.send(id::TRANSCRIPT, EM_SETREADONLY, 0, 0);
            w.send(id::TRANSCRIPT, EM_SETSEL, changed, self.length as isize);
            w.send(
                id::TRANSCRIPT,
                EM_REPLACESEL,
                0,
                super::native::wide(&c.text[prefix..]).as_ptr() as isize,
            );
            format(w, changed, c.len, Style::default());
            for &(s, e, style) in &c.spans {
                if e > changed {
                    format(w, s, e, style);
                }
            }
            super::links::publish(w, c.links, changed, c.len);
            w.send(id::TRANSCRIPT, EM_SETREADONLY, 1, 0);
            w.send(
                id::TRANSCRIPT,
                EM_SETSEL,
                selection.0.min(c.len),
                selection.1.min(c.len) as isize,
            );
            self.text = c.text;
            self.length = c.len;
            self.rows = anchors;
            w.send(id::TRANSCRIPT, WM_SETREDRAW, 1, 0);
            self.restore(w, &reading);
            super::native::redraw(w.handle(id::TRANSCRIPT));
        } else {
            self.rows = anchors;
        }
        self.version = Some(state.sequence);
        self.agent = agent.to_owned();
    }
    pub(super) fn find(&self, w: &Window, term: &str) -> bool {
        if term.is_empty() {
            return false;
        }
        let at = selection(w).1;
        let chars = self.text.encode_utf16().collect::<Vec<_>>();
        let needle = term.encode_utf16().collect::<Vec<_>>();
        let found = chars
            .windows(needle.len())
            .enumerate()
            .filter(|(_, s)| *s == needle)
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        let Some(i) = found.iter().find(|i| **i >= at).or(found.first()).copied() else {
            return false;
        };
        w.focus(id::TRANSCRIPT);
        w.send(id::TRANSCRIPT, EM_SETSEL, i, (i + needle.len()) as isize);
        w.send(id::TRANSCRIPT, EM_SCROLLCARET, 0, 0);
        true
    }
}
fn selection(w: &Window) -> (usize, usize) {
    let (mut a, mut b) = (0u32, 0u32);
    w.send(
        id::TRANSCRIPT,
        EM_GETSEL,
        (&raw mut a) as usize,
        (&raw mut b) as isize,
    );
    (a as usize, b as usize)
}
fn format(w: &Window, start: usize, end: usize, style: Style) {
    use windows::Win32::UI::Controls::RichEdit::{
        CFE_EFFECTS, CFM_BOLD, CFM_FACE, CFM_ITALIC, CHARFORMATW, EM_SETCHARFORMAT,
    };
    let mut face = [0; 32];
    for (dest, src) in face
        .iter_mut()
        .zip(if style.code { "Consolas" } else { "Segoe UI" }.encode_utf16())
    {
        *dest = src;
    }
    let fmt = CHARFORMATW {
        cbSize: size_of::<CHARFORMATW>() as u32,
        dwMask: CFM_FACE | CFM_BOLD | CFM_ITALIC,
        dwEffects: CFE_EFFECTS(u32::from(style.bold) | (u32::from(style.italic) << 1)),
        szFaceName: face,
        ..Default::default()
    };
    w.send(id::TRANSCRIPT, EM_SETSEL, start, end as isize);
    w.send(
        id::TRANSCRIPT,
        EM_SETCHARFORMAT,
        1,
        (&raw const fmt) as isize,
    );
}
