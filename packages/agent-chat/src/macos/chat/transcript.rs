//! Keep TextKit ranges keyed by durable event sequence. Stream updates touch
//! only the affected rows, including when a background task finishes mid-chat.
use super::{disclosure, markdown, reading};
use agent_chat_protocol::{ActivityItem, ActivityKind, ChatState, Message, Role};
use objc2_app_kit::{NSColor, NSFont, NSScrollView, NSTextView};
use objc2_foundation::{NSPoint, NSRange, NSString};
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
pub(super) struct Transcript {
    rows: BTreeMap<u64, String>,
    positions: Vec<(u64, NSRange)>,
    length: usize,
    agent: String,
    sequence: u64,
    expanded: HashSet<u64>,
    toggled: Option<u64>,
    request: Option<u64>,
    response_height: f64,
}

struct Row {
    text: String,
    label_len: usize,
    markdown: Option<markdown::Rendered>,
    disclosure_len: usize,
    activity: bool,
    secondary: bool,
    response_height: f64,
}

impl Row {
    fn message(message: &Message, agent: &str, pending: Option<(&str, f64)>) -> Self {
        let label = pending.map_or(
            match message.role {
                Role::Assistant => agent,
                Role::User => "You",
                Role::System => "Session",
                Role::Tool => "Tool activity",
            },
            |(label, _)| label,
        );
        let markdown = (message.role == Role::Assistant).then(|| markdown::parse(&message.text));
        let body = markdown.as_ref().map_or(message.text.as_str(), |m| &m.text);
        Self {
            // The last line reserves room for the actual native controls.
            // Its figure space has no visible ink and never duplicates the prompt.
            text: format!(
                "{label}\n{body}{}",
                if pending.is_some() { "\n\u{2007}" } else { "" }
            ),
            label_len: label.encode_utf16().count(),
            markdown,
            disclosure_len: 0,
            activity: false,
            secondary: message.role == Role::System && pending.is_none(),
            response_height: pending.map_or(0., |(_, h)| h),
        }
    }
    fn activity(item: &ActivityItem, expanded: bool) -> Self {
        let label = match item.kind {
            ActivityKind::Thought => "Reasoning",
            ActivityKind::Tool => "Tool",
            ActivityKind::Command => "Command",
            ActivityKind::Mcp => "MCP",
            ActivityKind::Agent => "Agent",
            ActivityKind::Compaction => "Compaction",
            ActivityKind::Plan => "Plan",
        };
        let inspector = !item.patches.is_empty()
            || item.turn_patch.is_some()
            || matches!(
                item.kind,
                ActivityKind::Agent | ActivityKind::Command | ActivityKind::Plan
            );
        let actionable = inspector || !item.body.is_empty();
        let mut title = String::new();
        if actionable {
            title.push_str(if expanded { "⌄  " } else { "›  " });
        }
        title.push_str(label);
        if !item.title.is_empty() && !item.title.eq_ignore_ascii_case(label) {
            title.push_str("  ·  ");
            title.push_str(&item.title);
        }
        if !item.status.is_empty() {
            title.push_str(" · ");
            title.push_str(&status_label(&item.status));
        }
        let disclosure_len = if actionable {
            title.encode_utf16().count()
        } else {
            0
        };
        let mut text = title;
        if expanded && !item.body.is_empty() {
            text.push('\n');
            text.push_str(&item.body);
        }
        Self {
            text,
            label_len: 0,
            markdown: None,
            disclosure_len,
            activity: true,
            secondary: true,
            response_height: 0.,
        }
    }
    fn style(&self, view: &NSTextView, sequence: u64, range: NSRange) {
        disclosure::clear(view, range);
        view.setFont_range(
            &NSFont::systemFontOfSize(if self.secondary { 13. } else { 15. }),
            range,
        );
        let color = if self.secondary {
            NSColor::secondaryLabelColor()
        } else {
            NSColor::textColor()
        };
        view.setTextColor_range(Some(&color), range);
        disclosure::paragraph(view, range, 3., 0., None);
        let label = NSRange::new(range.location, self.label_len);
        if self.label_len > 0 {
            view.setFont_range(&NSFont::systemFontOfSize_weight(12., 0.3), label);
            view.setTextColor_range(Some(&NSColor::secondaryLabelColor()), label);
            disclosure::paragraph(view, label, 0., 4., None);
        }
        let body = if self.activity {
            range.location
        } else {
            range.location + self.label_len + 1
        };
        if let Some(md) = &self.markdown {
            md.style(view, body);
        }
        if self.disclosure_len > 0 {
            disclosure::link(view, sequence, NSRange::new(body, self.disclosure_len));
        }
        if self.response_height > 0. {
            disclosure::paragraph(
                view,
                NSRange::new(range.end() - 1, 1),
                0.,
                0.,
                Some(self.response_height + 8.),
            );
        }
    }
}

fn status_label(status: &str) -> String {
    match status {
        "running" | "inProgress" | "in_progress" | "in-progress" => "In progress".into(),
        "done" | "completed" | "succeeded" => "Completed".into(),
        "failed" | "error" => "Failed".into(),
        "canceled" | "cancelled" => "Canceled".into(),
        "background" => "Running in background".into(),
        other => {
            let s = other.replace(['_', '-'], " ");
            let mut chars = s.chars();
            chars
                .next()
                .map(|c| c.to_uppercase().chain(chars).collect())
                .unwrap_or_default()
        }
    }
}

// Return the unchanged prefix in native UTF-16 units and in UTF-8 bytes.
fn prefix(old: &str, new: &str) -> (usize, usize) {
    let mut units = 0;
    let mut bytes = 0;
    for (a, b) in old.chars().zip(new.chars()) {
        if a != b {
            break;
        }
        units += a.len_utf16();
        bytes += a.len_utf8();
    }
    (units, bytes)
}

impl Transcript {
    pub(super) fn locate(&self, index: usize) -> Option<(u64, usize)> {
        let i = self
            .positions
            .partition_point(|(_, r)| r.location <= index)
            .checked_sub(1)?;
        let (seq, r) = self.positions[i];
        Some((seq, index - r.location))
    }
    pub(super) fn index(&self, (seq, offset): (u64, usize)) -> Option<usize> {
        let i = self
            .positions
            .binary_search_by_key(&seq, |(s, _)| *s)
            .ok()?;
        let r = self.positions[i].1;
        // Include the inter-row separator when the anchor is a blank line.
        Some((r.location + offset.min(r.length + 2)).min(self.length))
    }
    pub(super) fn request_range(&self) -> Option<NSRange> {
        let id = self.request?;
        let index = self.positions.binary_search_by_key(&id, |(s, _)| *s).ok()?;
        Some(self.positions[index].1)
    }

    pub(super) fn toggle(&mut self, seq: u64) {
        if !self.expanded.remove(&seq) {
            self.expanded.insert(seq);
        }
        self.toggled = Some(seq);
    }
    pub(super) fn present(
        &mut self,
        view: &NSTextView,
        scroll: &NSScrollView,
        state: &ChatState,
        agent: &str,
        reset: bool,
        response_height: f64,
    ) -> Vec<(u64, NSRange)> {
        let reset = reset || self.agent != agent || state.sequence < self.sequence;
        let request = state.pending_sequence;
        let response_changed =
            self.request != request || (self.response_height - response_height).abs() > 0.5;
        if !reset && self.sequence == state.sequence && self.toggled.is_none() && !response_changed
        {
            return self.positions.clone();
        }
        if reset {
            self.expanded.clear();
        }
        let mut changes = BTreeMap::new();
        for ((&seq, &revision), message) in state
            .message_sequences
            .iter()
            .zip(&state.message_revisions)
            .zip(&state.messages)
        {
            if reset
                || revision > self.sequence
                || (response_changed && (self.request == Some(seq) || request == Some(seq)))
            {
                let pending = request
                    .filter(|s| *s == seq)
                    .and(state.pending.as_ref())
                    .map(|d| (d.kind.label(), response_height));
                changes.insert(seq, Row::message(message, agent, pending));
            }
        }
        for ((&seq, &revision), item) in state
            .activity_sequences
            .iter()
            .zip(&state.activity_revisions)
            .zip(&state.activity)
        {
            if reset || revision > self.sequence || self.toggled == Some(seq) {
                changes.insert(seq, Row::activity(item, self.expanded.contains(&seq)));
            }
        }
        let toggled = self.toggled.take();
        self.request = request;
        self.response_height = response_height;
        self.sequence = state.sequence;
        self.agent = agent.to_owned();
        if changes.is_empty() && !reset {
            return self.positions.clone();
        }
        let selection = view.selectedRange();
        let selected = if !reset && selection.length > 0 {
            self.locate(selection.location)
                .zip(self.locate(selection.end()))
        } else {
            None
        };
        let visible = scroll.documentVisibleRect();
        let follow =
            reset || (toggled.is_none() && reading::at_end(view, scroll) && selection.length == 0);
        let anchor = if follow || self.length == 0 {
            None
        } else {
            // Keep the clicked heading under the pointer, or keep the first
            // visible text line in place across edits to earlier transcript rows.
            let index = toggled
                .and_then(|seq| {
                    self.positions
                        .iter()
                        .find(|(s, _)| *s == seq)
                        .map(|(_, r)| r.location)
                })
                .unwrap_or_else(|| {
                    view.characterIndexForInsertionAtPoint(NSPoint::new(
                        view.textContainerOrigin().x + 6.,
                        visible.origin.y + 1.,
                    ))
                    .min(self.length - 1)
                });
            self.locate(index)
                .zip(reading::line(view, index).map(|r| r.origin.y - visible.origin.y))
        };
        if reset {
            view.setString(&NSString::from_str(""));
            self.length = 0;
            self.rows.clear();
            self.positions.clear();
        }

        // Update existing ranges from the end so earlier ranges stay valid.
        let last = self.positions.last().map_or(0, |(s, _)| *s);
        let mut lengths_changed = false;
        let additions = changes.split_off(&last.saturating_add(1));
        for (seq, row) in changes.into_iter().rev() {
            let Ok(index) = self.positions.binary_search_by_key(&seq, |(key, _)| *key) else {
                continue;
            };
            let range = &mut self.positions[index].1;
            let old = self.rows.get(&seq).map_or("", String::as_str);
            let (unchanged, bytes) = prefix(old, &row.text);
            let suffix = &row.text[bytes..];
            let replaced = range.length - unchanged;
            if replaced > 0 || !suffix.is_empty() {
                view.replaceCharactersInRange_withString(
                    NSRange::new(range.location + unchanged, replaced),
                    &NSString::from_str(suffix),
                );
            }
            let new_length = unchanged + suffix.encode_utf16().count();
            lengths_changed |= range.length != new_length;
            range.length = new_length;
            row.style(view, seq, *range);
            self.rows.insert(seq, row.text);
        }
        if lengths_changed {
            let mut next = 0;
            for (_, range) in &mut self.positions {
                range.location = next;
                next += range.length + 2;
            }
            self.length = next.saturating_sub(2);
        }
        for (seq, row) in additions {
            let start = if self.positions.is_empty() {
                self.length
            } else {
                view.replaceCharactersInRange_withString(
                    NSRange::new(self.length, 0),
                    &NSString::from_str("\n\n"),
                );
                disclosure::clear(view, NSRange::new(self.length, 2));
                self.length + 2
            };
            view.replaceCharactersInRange_withString(
                NSRange::new(start, 0),
                &NSString::from_str(&row.text),
            );
            let range = NSRange::new(start, row.text.encode_utf16().count());
            row.style(view, seq, range);
            self.length = start + range.length;
            self.positions.push((seq, range));
            self.rows.insert(seq, row.text);
        }
        if reset {
            view.setSelectedRange(NSRange::new(0, 0));
        } else if let Some((start, end)) = selected
            && let (Some(start), Some(end)) = (self.index(start), self.index(end))
        {
            let retained = NSRange::new(start, end.saturating_sub(start));
            if view.selectedRange() != retained {
                view.setSelectedRange(retained);
            }
        }
        if follow {
            view.scrollRangeToVisible(NSRange::new(self.length, 0));
            reading::scroll_y(scroll, view.bounds().size.height);
        } else if let Some((position, relative_y)) = anchor
            && let Some(index) = self.index(position)
            && let Some(rect) = reading::line(view, index.min(self.length.saturating_sub(1)))
        {
            reading::scroll_y(scroll, rect.origin.y - relative_y);
        } else {
            reading::scroll_y(scroll, visible.origin.y);
        }
        self.positions.clone()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn streaming_edits_keep_utf16_character_boundaries() {
        use super::prefix;
        assert_eq!(prefix("Muse\na🦀", "Muse\na🦀界"), (8, 10));
        assert_eq!(prefix("You\nold", "You\nnew"), (4, 4));
        assert_eq!(prefix("Muse\nHello", "You\nHello"), (0, 0));
    }
    #[test]
    fn activity_details_expand_without_changing_their_title_range() {
        use super::{ActivityItem, Row};
        let item = ActivityItem {
            title: "Build".into(),
            body: "line one\nline two".into(),
            status: "done".into(),
            ..ActivityItem::default()
        };
        let closed = Row::activity(&item, false);
        let open = Row::activity(&item, true);
        assert!(!closed.text.contains("line one"));
        assert!(open.text.ends_with("line one\nline two"));
        assert_eq!(closed.disclosure_len, open.disclosure_len);
    }
}
