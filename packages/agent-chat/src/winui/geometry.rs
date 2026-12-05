//! Native text geometry for the app's own selectable transcript. Reactor 0.101
//! exposes scrolling metrics but keeps its WinUI objects private. Use public
//! WinUI interfaces on the XAML UI thread, without starting a UI Automation client.
#[rustfmt::skip]
#[expect(unsafe_code, dead_code, non_snake_case, non_upper_case_globals, unreachable_pub, clippy::undocumented_unsafe_blocks, reason = "windows-bindgen projects Microsoft WinMD ABI names, visibility, vtables and unused companions; regenerate using scripts/generate-winui-text.ps1.")]
mod bindings;

use self::bindings::*;
use agent_chat_client::ReadingPosition;
use std::{cell::RefCell, sync::Arc};
use windows_core::{EventRevoker, Interface, Weak};

#[derive(Default)]
pub(super) struct Document {
    pub(super) generation: u64,
    /// Rendered message sequence and first native paragraph, in document order.
    pub(super) events: Arc<Vec<(u64, u32)>>,
    pub(super) paragraphs: u32,
    pub(super) headings: Vec<(u32, f64)>,
}

thread_local! {
    static ROOT: RefCell<Weak<XamlRoot>> = const { RefCell::new(Weak::new()) };
    static FOCUS: RefCell<[Weak<UIElement>; 5]> = const { RefCell::new([const { Weak::new() }; 5]) };
}

pub(super) fn observe_root(
    ready: impl Fn(Option<usize>) + Send + Sync + 'static,
) -> windows_core::Result<EventRevoker> {
    FocusManager::GettingFocus(move |_, args| {
        let Some(node) = args.as_ref().and_then(|args| args.NewFocusedElement().ok()) else {
            return;
        };
        let Ok(leaf) = node.cast::<UIElement>() else {
            return;
        };
        let Ok(root) = leaf.XamlRoot() else { return };
        if !ROOT.with_borrow(|current| current.upgrade().as_ref() == Some(&root)) {
            if root
                .Content()
                .ok()
                .and_then(|content| content.cast().ok())
                .and_then(|content| find(&content, "agent-chat-window"))
                .is_some()
                && let Ok(weak) = root.downgrade()
            {
                ROOT.set(weak);
                FOCUS.set(Default::default());
                ready(None);
            } else {
                return;
            }
        }
        if let Some(index) = pane_of(node)
            && let Ok(weak) = leaf.downgrade()
        {
            FOCUS.with_borrow_mut(|panes| panes[index] = weak);
            ready(Some(index));
        }
    })
}

fn pane_of(mut node: DependencyObject) -> Option<usize> {
    loop {
        if let Ok(id) = AutomationProperties::GetAutomationId(&node)
            && let Some(index) = id
                .strip_prefix("chat-pane-")
                .and_then(|index| index.parse().ok())
            && index < 5
        {
            return Some(index);
        }
        node = VisualTreeHelper::GetParent(&node).ok()?;
    }
}

pub(super) fn focus_previous(index: usize) -> bool {
    let remembered = FOCUS.with_borrow(|panes| panes.get(index).and_then(Weak::upgrade));
    remembered.is_some_and(|leaf| {
        leaf.XamlRoot().ok().is_some_and(|root| {
            ROOT.with_borrow(|current| current.upgrade().as_ref() == Some(&root))
        }) && leaf.cast().ok().and_then(pane_of) == Some(index)
            && leaf.Focus(FocusState::Keyboard).unwrap_or(false)
    })
}

fn find(node: &DependencyObject, id: &str) -> Option<DependencyObject> {
    if AutomationProperties::GetAutomationId(node).is_ok_and(|value| value == id) {
        return Some(node.clone());
    }
    (0..VisualTreeHelper::GetChildrenCount(node).ok()?).find_map(|index| {
        let child = VisualTreeHelper::GetChild(node, index).ok()?;
        find(&child, id)
    })
}

pub(super) struct Surface {
    scroll: ScrollView,
    viewport: UIElement,
    element: UIElement,
    text: RichTextBlock,
    blocks: BlockCollection,
}

impl Surface {
    pub(super) fn locate(document: &Document) -> Option<Self> {
        if document.events.is_empty() {
            return None;
        }
        let content = ROOT
            .with_borrow(|root| root.upgrade())?
            .Content()
            .ok()?
            .cast()
            .ok()?;
        let scroll = find(&content, "conversation-scroll")?;
        let marker = find(
            &scroll,
            &format!("transcript-document-{}", document.generation),
        )?;
        let native = find(&marker, "transcript")?;
        let text = native.cast::<RichTextBlock>().ok()?;
        let blocks = text.Blocks().ok()?;
        (blocks.Size().ok()? == document.paragraphs).then_some(Self {
            scroll: scroll.cast().ok()?,
            viewport: scroll.cast().ok()?,
            element: native.cast().ok()?,
            text,
            blocks,
        })
    }

    pub(super) fn scroll_range(&self) -> Option<(f64, f64)> {
        Some((
            self.scroll.VerticalOffset().ok()?,
            self.scroll.ScrollableHeight().ok()?,
        ))
    }

    pub(super) fn arrange(&self, document: &Document) -> Option<()> {
        for &(index, size) in &document.headings {
            let element = self.blocks.GetAt(index).ok()?.cast::<TextElement>().ok()?;
            if element.FontSize().ok()? != size {
                element.SetFontSize(size).ok()?;
            }
        }
        self.viewport.UpdateLayout().ok()
    }

    fn paragraph(&self, index: u32) -> Option<Paragraph> {
        self.blocks.GetAt(index).ok()?.cast().ok()
    }

    fn y(&self, point: &TextPointer) -> Option<f64> {
        let rect = point.GetCharacterRect(LogicalDirection::Forward).ok()?;
        if rect.height <= 0.0 {
            return None;
        }
        let start = Point {
            x: rect.x,
            y: rect.y,
        };
        Some(
            self.element
                .TransformToVisual(&self.viewport)
                .ok()?
                .TransformPoint(start)
                .ok()?
                .y
                .into(),
        )
    }

    pub(super) fn capture(&self, document: &Document) -> Option<ReadingPosition> {
        let mut origin = self
            .viewport
            .TransformToVisual(&self.element)
            .ok()?
            .TransformPoint(Point { x: 0.0, y: 0.0 })
            .ok()?;
        origin.x = 0.0;
        origin.y = origin.y.max(0.0);
        let hit = self.text.GetPositionFromPoint(origin).ok()?;
        let symbol = hit.Offset().ok()?;
        let mut lo = 0;
        let mut hi = document.paragraphs - 1;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let end = self
                .blocks
                .GetAt(mid)
                .ok()?
                .cast::<TextElement>()
                .ok()?
                .ContentEnd()
                .ok()?
                .Offset()
                .ok()?;
            if end < symbol {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let event = document
            .events
            .partition_point(|(_, first)| *first <= lo)
            .checked_sub(1)?;
        let (sequence, first) = document.events[event];
        let mut utf16_offset = 0;
        for p in first..lo {
            utf16_offset += ParagraphText::read(self.paragraph(p)?)?.len + 1;
        }
        let paragraph = ParagraphText::read(self.paragraph(lo)?)?;
        let local = paragraph.offset(symbol);
        let point = paragraph.pointer(local)?;
        Some(ReadingPosition::Event {
            sequence,
            utf16_offset: utf16_offset + local,
            vertical_offset: self.y(&point)?.min(0.0),
        })
    }

    pub(super) fn target(
        &self,
        document: &Document,
        reading: &ReadingPosition,
        offset: f64,
    ) -> Option<f64> {
        let ReadingPosition::Event {
            sequence,
            utf16_offset,
            vertical_offset,
        } = reading
        else {
            return None;
        };
        if document.events.first()?.0 == *sequence && *utf16_offset == 0 && *vertical_offset > 0.0 {
            // The first WinUI candidate saved an absolute DIP offset in this exact shape.
            return Some(*vertical_offset);
        }
        let event = nearest_event(&document.events, *sequence)?;
        let (_, first) = document.events[event];
        let end = document
            .events
            .get(event + 1)
            .map_or(document.paragraphs, |item| item.1);
        let mut remaining = if document.events[event].0 == *sequence {
            *utf16_offset
        } else {
            0
        };
        for index in first..end {
            let p = ParagraphText::read(self.paragraph(index)?)?;
            if remaining <= p.len || index + 1 == end {
                return Some(offset + self.y(&p.pointer(remaining.min(p.len))?)? - vertical_offset);
            }
            remaining -= p.len + 1;
        }
        None
    }
}

fn nearest_event(events: &[(u64, u32)], sequence: u64) -> Option<usize> {
    let after = events.partition_point(|(seq, _)| *seq < sequence);
    match (after.checked_sub(1), events.get(after)) {
        (Some(before), Some(next)) if sequence - events[before].0 < next.0 - sequence => {
            Some(before)
        }
        (_, Some(_)) => Some(after),
        (before, None) => before,
    }
}

// XAML counts element boundaries as symbols. Only characters, explicit line
// breaks and paragraph separators count toward the stored UTF-16 offset.
struct Piece {
    start: TextPointer,
    symbol: i32,
    len: usize,
}
struct ParagraphText {
    start: TextPointer,
    pieces: Vec<Piece>,
    len: usize,
}

impl ParagraphText {
    fn read(p: Paragraph) -> Option<Self> {
        let mut result = Self {
            start: p.cast::<TextElement>().ok()?.ContentStart().ok()?,
            pieces: Vec::new(),
            len: 0,
        };
        result.append(p.Inlines().ok()?)?;
        Some(result)
    }

    fn append(&mut self, inlines: InlineCollection) -> Option<()> {
        for index in 0..inlines.Size().ok()? {
            let inline = inlines.GetAt(index).ok()?;
            if let Ok(span) = inline.cast::<Span>() {
                self.append(span.Inlines().ok()?)?;
                continue;
            }
            let element = inline.cast::<TextElement>().ok()?;
            let start = element.ContentStart().ok()?;
            let symbol = start.Offset().ok()?;
            let len = if inline.cast::<Run>().is_ok() {
                usize::try_from(element.ContentEnd().ok()?.Offset().ok()? - symbol).ok()?
            } else {
                // The only other inline emitted by the transcript is LineBreak.
                1
            };
            self.pieces.push(Piece { start, symbol, len });
            self.len += len;
        }
        Some(())
    }

    fn offset(&self, symbol: i32) -> usize {
        displayed_offset(
            symbol,
            self.pieces.iter().map(|piece| (piece.symbol, piece.len)),
        )
    }

    fn pointer(&self, mut offset: usize) -> Option<TextPointer> {
        for (index, piece) in self.pieces.iter().enumerate() {
            if offset < piece.len || index + 1 == self.pieces.len() {
                let delta = i32::try_from(offset.min(piece.len)).ok()?;
                return piece
                    .start
                    .GetPositionAtOffset(delta, LogicalDirection::Forward)
                    .ok();
            }
            offset -= piece.len;
        }
        Some(self.start.clone())
    }
}

fn displayed_offset(symbol: i32, pieces: impl Iterator<Item = (i32, usize)>) -> usize {
    pieces
        .map(|(start, len)| (symbol.saturating_sub(start).max(0) as usize).min(len))
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_symbols_exclude_markup_and_preserve_utf16_and_line_breaks() {
        // A Run, the Run inside a Hyperlink, a LineBreak, and the final Run.
        let pieces = [(2, "🦀".encode_utf16().count()), (8, 3), (13, 1), (16, 2)];
        for (native, logical) in [(1, 0), (4, 2), (7, 2), (9, 3), (12, 5), (15, 6), (18, 8)] {
            assert_eq!(displayed_offset(native, pieces.into_iter()), logical);
        }
    }
    #[test]
    fn hidden_activity_uses_nearest_visible_passage() {
        let entries = [(2, 0), (10, 3), (18, 6)];
        assert_eq!(nearest_event(&entries, 1), Some(0));
        assert_eq!(nearest_event(&entries, 5), Some(0));
        assert_eq!(nearest_event(&entries, 6), Some(1));
        assert_eq!(nearest_event(&entries, 10), Some(1));
        assert_eq!(nearest_event(&entries, 20), Some(2));
        assert_eq!(nearest_event(&[], 2), None);
    }
}
