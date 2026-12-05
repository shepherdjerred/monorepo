use super::{Desktop, Msg};
use agent_chat_client::{ClientState, HostIdentity};
use agent_chat_protocol::{ChatId, Message, Role, TurnStatus};
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use std::{
    cell::Cell,
    rc::Rc,
    sync::{Arc, mpsc},
};
use windows_reactor::{
    Border, Button, Flyout, FlyoutExt, RichText, RichTextBlock, RichTextHyperlink, RichTextInline,
    RichTextParagraph, RichTextRun, ScrollView, StackPanel, TextBlock, TextWrapping, View,
    ViewContext,
};

#[derive(Clone, Debug, PartialEq, Eq)]
struct Conversation {
    host: Option<HostIdentity>,
    chat: Option<ChatId>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Boundary {
    messages: usize,
    last_bytes: usize,
}

impl Boundary {
    fn at_end(messages: &[Message]) -> Self {
        Self {
            messages: messages.len(),
            last_bytes: messages.last().map_or(0, |message| message.text.len()),
        }
    }
}

#[derive(Clone, Default)]
struct References {
    code: Vec<CodeReference>,
    links: Vec<(String, String)>,
    preceding_code: usize,
    paragraph_cursor: usize,
    headings: Vec<(u32, f64)>,
}

#[derive(Clone)]
struct CodeReference {
    label: String,
    text: String,
}

#[derive(Default)]
struct Baker {
    conversation: Option<Conversation>,
    history: Arc<Vec<RichTextParagraph>>,
    completed_messages: usize,
    references: Arc<References>,
    events: Arc<Vec<(u64, u32)>>,
}

struct Work {
    generation: u64,
    conversation: Conversation,
    active: bool,
    messages: Vec<Message>,
    sequences: Vec<u64>,
}

pub(super) struct Baked {
    generation: u64,
    history: Arc<Vec<RichTextParagraph>>,
    references: Arc<References>,
    streaming: Vec<RichTextParagraph>,
    live_references: References,
    messages: Vec<Message>,
    boundary: Boundary,
    events: Arc<Vec<(u64, u32)>>,
}

impl Baker {
    fn render(&mut self, work: Work) -> Baked {
        let messages = &work.messages;
        if Some(&work.conversation) != self.conversation.as_ref()
            || messages.len() < self.completed_messages
        {
            self.conversation = Some(work.conversation);
            self.history = Arc::default();
            self.references = Arc::default();
            self.events = Arc::default();
            self.completed_messages = 0;
        }
        let live_start = if work.active {
            messages
                .iter()
                .rposition(|message| message.role == Role::User)
                .map_or(0, |i| i + 1)
        } else {
            messages.len()
        };
        for (message, &sequence) in messages
            .iter()
            .zip(&work.sequences)
            .take(live_start)
            .skip(self.completed_messages)
        {
            if message.role != Role::Tool {
                Arc::make_mut(&mut self.events).push((sequence, self.history.len() as u32));
                Arc::make_mut(&mut self.history).extend(render(
                    message.role,
                    &message.text,
                    Arc::make_mut(&mut self.references),
                ));
            }
        }
        self.completed_messages = live_start;
        let mut live_references = References {
            preceding_code: self.references.code.len(),
            paragraph_cursor: self.history.len(),
            ..References::default()
        };
        let mut events = self.events.clone();
        let mut streaming = Vec::new();
        for (message, &sequence) in messages.iter().zip(&work.sequences).skip(live_start) {
            if message.role != Role::Tool {
                Arc::make_mut(&mut events)
                    .push((sequence, (self.history.len() + streaming.len()) as u32));
                streaming.extend(render(message.role, &message.text, &mut live_references));
            }
        }
        Baked {
            generation: work.generation,
            history: self.history.clone(),
            references: self.references.clone(),
            streaming,
            live_references,
            boundary: Boundary::at_end(messages),
            events,
            messages: work.messages,
        }
    }
}

pub(super) struct Transcript {
    requests: mpsc::Sender<Work>,
    generation: u64,
    applied: u64,
    key: Option<(Conversation, u64)>,
    document: RichText,
    continuation: Option<RichText>,
    published: Option<Boundary>,
    interacting: Rc<Cell<bool>>,
    last: Option<Baked>,
    pub(super) displayed: super::geometry::Document,
}

impl Transcript {
    pub(super) fn new(publish: impl Fn(Baked) -> bool + Send + 'static) -> Self {
        let (requests, work) = mpsc::channel();
        std::thread::spawn(move || {
            let mut baker = Baker::default();
            while let Ok(first) = work.recv() {
                let latest = work.try_iter().last().unwrap_or(first);
                if !publish(baker.render(latest)) {
                    break;
                }
            }
        });
        Self {
            requests,
            generation: 0,
            applied: 0,
            key: None,
            document: RichText::new([]),
            continuation: None,
            published: None,
            interacting: Rc::new(Cell::new(false)),
            last: None,
            displayed: Default::default(),
        }
    }

    pub(super) fn update(&mut self, client: &ClientState) {
        let conversation = Conversation {
            host: client.host_identity.clone(),
            chat: client.selected.as_ref().map(|chat| chat.id.clone()),
        };
        let key = (conversation.clone(), client.state.sequence);
        if self.key.as_ref() == Some(&key) {
            return;
        }
        if self
            .key
            .as_ref()
            .is_none_or(|previous| previous.0 != conversation)
        {
            self.document = RichText::new([]);
            self.continuation = None;
            self.published = None;
            self.interacting.set(false);
            self.last = None;
            self.displayed = Default::default();
            self.applied = self.generation + 1;
        }
        self.key = Some(key);
        self.generation += 1;
        _ = self.requests.send(Work {
            generation: self.generation,
            conversation,
            active: matches!(
                client.state.status,
                TurnStatus::Running | TurnStatus::Waiting { .. }
            ),
            messages: client.state.messages.clone(),
            sequences: client.message_sequences.clone(),
        });
    }

    pub(super) fn apply(&mut self, output: Baked) {
        if output.generation < self.applied {
            return;
        }
        self.applied = output.generation;
        self.last = Some(output);
        self.publish();
    }

    pub(super) fn interaction_changed(&mut self, active: bool) {
        self.interacting.set(active);
        self.publish();
    }

    pub(super) fn is_interacting(&self) -> bool {
        self.interacting.get()
    }

    fn publish(&mut self) {
        let Some(last) = &self.last else { return };
        if self.interacting.get()
            && let Some(boundary) = self.published
        {
            // Reactor rebuilds native Blocks when this property changes. Hold the displayed
            // document still while it contains a selection and render only new text below it.
            let continuation = continuation(&last.messages, boundary);
            self.continuation = (!continuation.is_empty()).then(|| RichText::new(continuation));
        } else {
            self.continuation = None;
            self.published = Some(last.boundary);
            self.displayed = super::geometry::Document {
                generation: last.generation,
                events: last.events.clone(),
                paragraphs: (last.history.len() + last.streaming.len()) as u32,
                headings: last
                    .references
                    .headings
                    .iter()
                    .chain(&last.live_references.headings)
                    .copied()
                    .collect(),
            };
            self.document = RichText::new(last.history.iter().chain(&last.streaming).cloned());
        }
    }

    pub(super) fn view(&self, context: &ViewContext<Desktop>) -> View {
        let original = rich_text(self.document.clone())
            .automation_id("transcript")
            .automation_name("Conversation transcript");
        let mut transcript = vec![original.into()];
        if let Some(continuation) = &self.continuation {
            transcript.push(
                rich_text(continuation.clone())
                    .automation_name("Incoming reply")
                    .into(),
            );
        }
        let sender = context.sender();
        let selecting = self.interacting.clone();
        let key_sender = context.sender();
        let key_selecting = self.interacting.clone();
        let document = Border::new()
            .automation_id(format!("transcript-document-{}", self.displayed.generation))
            .on_pointer_pressed(windows_reactor::RoutedCallback::new(
                move |position: windows_reactor::PointerEventInfo| {
                    if position.is_left_button_pressed {
                        selecting.set(true);
                        _ = sender.send(Msg::TranscriptInteraction(true));
                    }
                    false
                },
            ))
            .on_preview_key_down(windows_reactor::RoutedCallback::new(
                move |key: windows_reactor::KeyEventInfo| {
                    if key
                        .modifiers
                        .contains(windows_reactor::InputModifiers::SHIFT)
                        || (key.original_key == windows_reactor::VirtualKey::A
                            && key
                                .modifiers
                                .contains(windows_reactor::InputModifiers::CONTROL))
                    {
                        key_selecting.set(true);
                        _ = key_sender.send(Msg::TranscriptInteraction(true));
                    }
                    false
                },
            ))
            .on_got_focus(context.callback(|_| Msg::TranscriptInteraction(true)))
            .on_lost_focus(context.callback(|_| Msg::TranscriptInteraction(false)))
            .content(StackPanel::new().children(transcript));
        StackPanel::new()
            .spacing(8.0)
            .children((document, self.reference_actions(context)))
            .into()
    }

    fn reference_actions(&self, context: &ViewContext<Desktop>) -> View {
        let Some(last) = &self.last else {
            return StackPanel::new().into();
        };
        let mut actions: Vec<View> = last
            .references
            .code
            .iter()
            .chain(&last.live_references.code)
            .map(|code| {
                let text = code.text.clone();
                Button::new()
                    .content(format!("Copy {}", code.label))
                    .on_click(context.callback(move |()| Msg::Copy(text.clone())))
                    .into()
            })
            .collect();
        actions.extend(
            last.references
                .links
                .iter()
                .chain(&last.live_references.links)
                .map(|(label, uri)| {
                    let target = uri.clone();
                    StackPanel::new()
                        .spacing(4.0)
                        .children((
                            TextBlock::new()
                                .text(uri)
                                .max_width(400.0)
                                .text_wrapping(TextWrapping::Wrap),
                            Button::new()
                                .content(
                                    TextBlock::new()
                                        .text(format!("Copy link address for {label}"))
                                        .max_width(400.0)
                                        .text_wrapping(TextWrapping::Wrap),
                                )
                                .on_click(context.callback(move |()| Msg::Copy(target.clone()))),
                        ))
                        .into()
                }),
        );
        if actions.is_empty() {
            return StackPanel::new().into();
        }
        Button::new()
            .content("Code and links")
            .flyout_with(Flyout::rich(
                ScrollView::new()
                    .max_height(420.0)
                    .content(StackPanel::new().spacing(8.0).children(actions)),
            ))
    }
}

fn continuation(messages: &[Message], from: Boundary) -> Vec<RichTextParagraph> {
    let mut result = Vec::new();
    if let Some(last) = from
        .messages
        .checked_sub(1)
        .and_then(|index| messages.get(index))
        && last.role != Role::Tool
        && let Some(tail) = last.text.get(from.last_bytes..)
        && !tail.is_empty()
    {
        result.push(RichTextParagraph::new([plain(tail)]));
    }
    for message in messages
        .iter()
        .skip(from.messages)
        .filter(|message| message.role != Role::Tool)
    {
        result.extend(plain_message(message.role, &message.text));
    }
    result
}

fn rich_text(paragraphs: RichText) -> RichTextBlock {
    RichTextBlock::new()
        .font_size(15.0)
        .is_text_selection_enabled(true)
        .text_wrapping(TextWrapping::Wrap)
        .paragraphs(paragraphs)
}

fn render(role: Role, text: &str, references: &mut References) -> Vec<RichTextParagraph> {
    if role != Role::Assistant {
        references.paragraph_cursor += 3;
        return Vec::from(plain_message(role, text));
    }
    let mut paragraphs = vec![speaker(role)];
    let mut inlines = Vec::new();
    let mut bold = 0u32;
    let mut italic = 0u32;
    let mut lists = Vec::new();
    let mut link: Option<(String, String)> = None;
    let mut code: Option<String> = None;
    for event in Parser::new(text) {
        match event {
            Event::Start(Tag::Strong) => bold += 1,
            Event::Start(Tag::Heading { level, .. }) => {
                bold += 1;
                let size = match level {
                    pulldown_cmark::HeadingLevel::H1 => 28.0,
                    pulldown_cmark::HeadingLevel::H2 => 20.0,
                    _ => 16.0,
                };
                references.headings.push((
                    (references.paragraph_cursor + paragraphs.len()) as u32,
                    size,
                ));
            }
            Event::End(TagEnd::Strong) => bold = bold.saturating_sub(1),
            Event::End(TagEnd::Heading(_)) => {
                bold = bold.saturating_sub(1);
                end_paragraph(&mut paragraphs, &mut inlines);
            }
            Event::Start(Tag::Emphasis) => italic += 1,
            Event::End(TagEnd::Emphasis) => italic = italic.saturating_sub(1),
            Event::Start(Tag::List(start)) => lists.push(start),
            Event::End(TagEnd::List(_)) => {
                lists.pop();
            }
            Event::Start(Tag::Item) => {
                let marker = if let Some(Some(number)) = lists.last_mut() {
                    let marker = format!("{number}. ");
                    *number = number.saturating_add(1);
                    marker
                } else {
                    "• ".to_owned()
                };
                inlines.push(plain(marker));
            }
            Event::Start(Tag::CodeBlock(kind)) => {
                code = Some(String::new());
                let language = match kind {
                    pulldown_cmark::CodeBlockKind::Fenced(info) => info
                        .split_whitespace()
                        .next()
                        .unwrap_or_default()
                        .chars()
                        .take(24)
                        .collect(),
                    pulldown_cmark::CodeBlockKind::Indented => String::new(),
                };
                let number = references.preceding_code + references.code.len() + 1;
                let label = if language.is_empty() {
                    format!("code block {number}")
                } else {
                    format!("code block {number} ({language})")
                };
                paragraphs.push(RichTextParagraph::new([emphasized(&label)]));
                references.code.push(CodeReference {
                    label,
                    text: String::new(),
                });
            }
            Event::End(TagEnd::CodeBlock) => {
                if let Some(code) = code.take() {
                    for (i, line) in code.lines().enumerate() {
                        if i > 0 {
                            inlines.push(RichTextInline::LineBreak);
                        }
                        inlines.push(plain(line));
                    }
                    if let Some(reference) = references.code.last_mut() {
                        reference.text = code;
                    }
                }
                end_paragraph(&mut paragraphs, &mut inlines);
            }
            Event::End(TagEnd::Paragraph | TagEnd::Item) => {
                end_paragraph(&mut paragraphs, &mut inlines);
            }
            Event::Start(Tag::Link { dest_url, .. }) => {
                link = Some((dest_url.into_string(), String::new()))
            }
            Event::End(TagEnd::Link) => {
                if let Some((uri, text)) = link.take() {
                    if url::Url::parse(&uri)
                        .is_ok_and(|url| matches!(url.scheme(), "https" | "http"))
                    {
                        references.links.push((text.clone(), uri.clone()));
                        inlines.push(RichTextInline::Hyperlink(RichTextHyperlink { text, uri }));
                    } else {
                        inlines.push(plain(text));
                    }
                }
            }
            Event::Text(content)
            | Event::Code(content)
            | Event::Html(content)
            | Event::InlineHtml(content) => {
                if let Some(code) = code.as_mut() {
                    code.push_str(&content);
                } else if let Some((_, label)) = link.as_mut() {
                    label.push_str(&content);
                } else {
                    inlines.push(RichTextInline::Run(RichTextRun {
                        text: content.into_string(),
                        is_bold: bold > 0,
                        is_italic: italic > 0,
                    }));
                }
            }
            Event::SoftBreak | Event::HardBreak => inlines.push(RichTextInline::LineBreak),
            _ => {}
        }
    }
    end_paragraph(&mut paragraphs, &mut inlines);
    paragraphs.push(RichTextParagraph::default());
    references.paragraph_cursor += paragraphs.len();
    paragraphs
}

fn speaker(role: Role) -> RichTextParagraph {
    let name = match role {
        Role::User => "You",
        Role::Assistant => "Agent",
        Role::Tool => "Tool activity",
        Role::System => "Status",
    };
    RichTextParagraph::new([emphasized(name)])
}

fn plain_message(role: Role, text: &str) -> [RichTextParagraph; 3] {
    [
        speaker(role),
        RichTextParagraph::new([plain(text)]),
        RichTextParagraph::default(),
    ]
}

fn plain(text: impl Into<String>) -> RichTextInline {
    RichTextInline::Run(RichTextRun::plain(text))
}

fn emphasized(text: &str) -> RichTextInline {
    RichTextInline::Run(RichTextRun {
        text: text.to_owned(),
        is_bold: true,
        is_italic: false,
    })
}

fn end_paragraph(paragraphs: &mut Vec<RichTextParagraph>, inlines: &mut Vec<RichTextInline>) {
    if !inlines.is_empty() {
        paragraphs.push(RichTextParagraph::new(std::mem::take(inlines)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversation_map_keeps_event_identity_across_stream_completion() {
        let conversation = Conversation {
            host: None,
            chat: Some(ChatId("chat".into())),
        };
        let messages = vec![
            Message {
                role: Role::User,
                text: "Hi".into(),
            },
            Message {
                role: Role::Tool,
                text: "work".into(),
            },
            Message {
                role: Role::Assistant,
                text: "## Answer\n\n🦀".into(),
            },
        ];
        let mut baker = Baker::default();
        let work = |active| Work {
            generation: 1,
            conversation: conversation.clone(),
            active,
            messages: messages.clone(),
            sequences: vec![3, 5, 8],
        };
        let streamed = baker.render(work(true));
        assert_eq!(&*streamed.events, &[(3, 0), (8, 3)]);
        assert_eq!(streamed.live_references.headings, [(4, 20.0)]);
        let completed = baker.render(work(false));
        assert_eq!(completed.events, streamed.events);
        assert_eq!(
            completed.references.headings,
            streamed.live_references.headings
        );
    }

    #[test]
    fn selection_continuation_does_not_duplicate_the_selected_assistant_prefix() {
        let before = vec![
            Message {
                role: Role::User,
                text: "Initial request".into(),
            },
            Message {
                role: Role::Assistant,
                text: "Response 🦀".into(),
            },
        ];
        let boundary = Boundary::at_end(&before);
        let mut after = before;
        after[1].text.push_str(" continued");
        after.push(Message {
            role: Role::System,
            text: "Decision recorded".into(),
        });
        let mut expected = vec![RichTextParagraph::new([plain(" continued")])];
        expected.extend(plain_message(Role::System, "Decision recorded"));
        assert_eq!(continuation(&after, boundary), expected);
    }

    #[test]
    fn each_code_block_and_web_link_has_its_own_copy_target() {
        let mut references = References {
            preceding_code: 2,
            ..References::default()
        };
        let reply = concat!(
            "[docs](https://example.com/guide)\n\n",
            "```rust\nlet answer = 42;\n```\n\n",
            "```text\nsecond snippet\n```\n\n",
            "[local](file:///private.txt)",
        );
        render(Role::Assistant, reply, &mut references);
        assert_eq!(references.code.len(), 2);
        assert_eq!(references.code[0].label, "code block 3 (rust)");
        assert_eq!(references.code[0].text, "let answer = 42;\n");
        assert_eq!(references.code[1].text, "second snippet\n");
        assert_eq!(
            references.links,
            vec![("docs".into(), "https://example.com/guide".into())]
        );
    }
}
