//! CommonMark converted into plain TextKit storage and native attribute ranges.
use objc2_app_kit::{
    NSBackgroundColorAttributeName, NSColor, NSFont, NSFontAttributeName,
    NSFontDescriptorSymbolicTraits, NSLinkAttributeName, NSMutableParagraphStyle,
    NSParagraphStyleAttributeName, NSTextView, NSUnderlineStyleAttributeName,
};
use objc2_foundation::{NSNumber, NSRange, NSString, NSURL};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};

#[derive(Clone)]
enum Style {
    Strong,
    Heading(u8),
    Code { block: bool },
    Emphasis,
    Quote,
    Link(String),
}
#[derive(Clone, Default)]
pub(super) struct Rendered {
    pub(super) text: String,
    spans: Vec<(NSRange, Style)>,
}

pub(super) fn parse(raw: &str) -> Rendered {
    let mut out = Rendered::default();
    let mut units = 0;
    let mut stack: Vec<(TagEnd, usize, Style)> = Vec::new();
    let mut lists: Vec<Option<u64>> = Vec::new();
    let mut pending = 0;
    fn push(out: &mut Rendered, units: &mut usize, pending: &mut usize, s: &str) {
        if s.is_empty() {
            return;
        }
        if !out.text.is_empty() {
            for _ in 0..*pending {
                out.text.push('\n');
                *units += 1;
            }
        }
        *pending = 0;
        out.text.push_str(s);
        *units += s.encode_utf16().count();
    }
    for event in Parser::new_ext(raw, Options::ENABLE_TASKLISTS | Options::ENABLE_TABLES) {
        match event {
            Event::Start(tag) => {
                let end = tag.to_end();
                let style = match tag {
                    Tag::Strong => Some(Style::Strong),
                    Tag::Heading { level, .. } => Some(Style::Heading(level as u8)),
                    Tag::Emphasis => Some(Style::Emphasis),
                    Tag::CodeBlock(_) => Some(Style::Code { block: true }),
                    Tag::Link { dest_url, .. }
                        if dest_url.starts_with("https://") || dest_url.starts_with("http://") =>
                    {
                        Some(Style::Link(dest_url.into_string()))
                    }
                    Tag::List(n) => {
                        lists.push(n);
                        None
                    }
                    Tag::Item => {
                        let indent = "  ".repeat(lists.len().saturating_sub(1));
                        let prefix = if let Some(Some(n)) = lists.last_mut() {
                            let v = format!("{n}. ");
                            *n += 1;
                            v
                        } else {
                            "• ".into()
                        };
                        push(
                            &mut out,
                            &mut units,
                            &mut pending,
                            &format!("{indent}{prefix}"),
                        );
                        None
                    }
                    Tag::BlockQuote(_) => {
                        push(&mut out, &mut units, &mut pending, "› ");
                        Some(Style::Quote)
                    }
                    _ => None,
                };
                if let Some(style) = style {
                    stack.push((
                        end,
                        units + if out.text.is_empty() { 0 } else { pending },
                        style,
                    ));
                }
            }
            Event::End(tag) => {
                if stack.last().is_some_and(|s| s.0 == tag)
                    && let Some((_, start, style)) = stack.pop()
                    && units > start
                {
                    out.spans.push((NSRange::new(start, units - start), style));
                }
                match tag {
                    TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::CodeBlock => pending = 2,
                    TagEnd::Item | TagEnd::TableRow | TagEnd::TableHead => pending = 1,
                    TagEnd::TableCell => push(&mut out, &mut units, &mut pending, "  "),
                    TagEnd::List(_) => {
                        lists.pop();
                        pending = 2;
                    }
                    _ => {}
                }
            }
            Event::Code(s) => {
                let start = units + if out.text.is_empty() { 0 } else { pending };
                push(&mut out, &mut units, &mut pending, &s);
                out.spans.push((
                    NSRange::new(start, units - start),
                    Style::Code { block: false },
                ));
            }
            Event::Text(s)
            | Event::Html(s)
            | Event::InlineHtml(s)
            | Event::InlineMath(s)
            | Event::DisplayMath(s)
            | Event::FootnoteReference(s) => push(&mut out, &mut units, &mut pending, &s),
            Event::SoftBreak => push(&mut out, &mut units, &mut pending, " "),
            Event::HardBreak => pending = 1,
            Event::Rule => push(&mut out, &mut units, &mut pending, "────────"),
            Event::TaskListMarker(checked) => push(
                &mut out,
                &mut units,
                &mut pending,
                if checked { "☑ " } else { "☐ " },
            ),
        }
    }
    out
}

impl Rendered {
    #[expect(
        unsafe_code,
        reason = "TextKit's installed text storage and typed link attribute"
    )]
    pub(super) fn style(&self, view: &NSTextView, base: usize) {
        // SAFETY: the NSTextView owns its original text system for the entire call.
        let Some(storage) = (unsafe { view.textStorage() }) else {
            return;
        };
        // Apply broad outer styles first, preserving a code span inside a heading.
        for (offset, style) in self.spans.iter().rev() {
            let range = NSRange::new(base + offset.location, offset.length);
            match style {
                Style::Strong | Style::Emphasis => {
                    let modifier = if matches!(style, Style::Strong) {
                        NSFontDescriptorSymbolicTraits::TraitBold
                    } else {
                        NSFontDescriptorSymbolicTraits::TraitItalic
                    };
                    let mut index = range.location;
                    while index < range.end() {
                        let mut run = NSRange::new(0, 0);
                        // SAFETY: style spans are UTF-16 ranges in this storage;
                        // effectiveRange receives a writable local NSRange.
                        let value = unsafe {
                            storage.attribute_atIndex_effectiveRange(
                                NSFontAttributeName,
                                index,
                                &raw mut run,
                            )
                        };
                        let end = run.end().min(range.end());
                        if end <= index {
                            break;
                        }
                        if let Some(font) = value.and_then(|v| v.downcast::<NSFont>().ok()) {
                            let descriptor = font.fontDescriptor();
                            let descriptor = descriptor.fontDescriptorWithSymbolicTraits(
                                descriptor.symbolicTraits() | modifier,
                            );
                            if let Some(font) =
                                NSFont::fontWithDescriptor_size(&descriptor, font.pointSize())
                            {
                                view.setFont_range(&font, NSRange::new(index, end - index));
                            }
                        }
                        index = end;
                    }
                }
                Style::Heading(level) => {
                    let size = match level {
                        1 => 21.,
                        2 => 18.,
                        _ => 16.,
                    };
                    view.setFont_range(&NSFont::boldSystemFontOfSize(size), range);
                }
                Style::Quote => {
                    view.setTextColor_range(Some(&NSColor::secondaryLabelColor()), range);
                    let p = NSMutableParagraphStyle::new();
                    p.setFirstLineHeadIndent(8.);
                    p.setHeadIndent(16.);
                    p.setLineSpacing(3.);
                    // SAFETY: paragraph styles are the documented attribute value.
                    unsafe {
                        storage.addAttribute_value_range(NSParagraphStyleAttributeName, &p, range);
                    }
                }
                Style::Code { block } => {
                    view.setFont_range(&NSFont::monospacedSystemFontOfSize_weight(13., 0.), range);
                    // SAFETY: NSColor and NSParagraphStyle are the documented attribute types.
                    unsafe {
                        storage.addAttribute_value_range(
                            NSBackgroundColorAttributeName,
                            &NSColor::quaternarySystemFillColor(),
                            range,
                        );
                        if *block {
                            let p = NSMutableParagraphStyle::new();
                            p.setFirstLineHeadIndent(10.);
                            p.setHeadIndent(10.);
                            p.setLineSpacing(2.);
                            storage.addAttribute_value_range(
                                NSParagraphStyleAttributeName,
                                &p,
                                range,
                            );
                        }
                    }
                }
                Style::Link(url) => {
                    if let Some(url) = NSURL::URLWithString(&NSString::from_str(url)) {
                        // SAFETY: NSURL is the documented value type for NSLinkAttributeName.
                        unsafe {
                            storage.addAttribute_value_range(NSLinkAttributeName, &url, range);
                            storage.addAttribute_value_range(
                                NSUnderlineStyleAttributeName,
                                &NSNumber::new_i32(1),
                                range,
                            );
                        }
                        view.setTextColor_range(Some(&NSColor::linkColor()), range);
                    }
                }
            }
        }
    }
}
