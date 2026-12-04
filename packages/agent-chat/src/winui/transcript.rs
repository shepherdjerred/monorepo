use agent_chat_client::ClientState;
use agent_chat_protocol::{ChatId, Message, Role, TurnStatus};
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use std::sync::{Arc, mpsc};
use windows_reactor::{
    RichText, RichTextBlock, RichTextHyperlink, RichTextInline, RichTextParagraph, RichTextRun,
    StackPanel, TextWrapping, View,
};

#[derive(Default)]
struct Baker {
    chat: Option<ChatId>,
    history: Arc<Vec<RichTextParagraph>>,
    completed_messages: usize,
    code: Arc<Vec<String>>,
}

struct Work {
    generation: u64,
    chat: Option<ChatId>,
    active: bool,
    messages: Vec<Message>,
}

pub(super) struct Baked {
    generation: u64,
    history: Arc<Vec<RichTextParagraph>>,
    code: Arc<Vec<String>>,
    streaming: Vec<RichTextParagraph>,
    live_code: Vec<String>,
}

impl Baker {
    fn render(&mut self, work: Work) -> Baked {
        let messages = &work.messages;
        if work.chat != self.chat || messages.len() < self.completed_messages {
            self.chat = work.chat;
            self.history = Arc::default();
            self.code = Arc::default();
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
        for message in messages
            .iter()
            .take(live_start)
            .skip(self.completed_messages)
        {
            if message.role != Role::Tool {
                Arc::make_mut(&mut self.history).extend(render(
                    message.role,
                    &message.text,
                    Arc::make_mut(&mut self.code),
                ));
            }
        }
        self.completed_messages = live_start;
        let mut live_code = Vec::new();
        let streaming = messages
            .iter()
            .skip(live_start)
            .filter(|message| message.role != Role::Tool)
            .flat_map(|message| render(message.role, &message.text, &mut live_code))
            .collect();
        Baked {
            generation: work.generation,
            history: self.history.clone(),
            code: self.code.clone(),
            streaming,
            live_code,
        }
    }
}

pub(super) struct Transcript {
    requests: mpsc::Sender<Work>,
    generation: u64,
    applied: u64,
    key: Option<(Option<ChatId>, u64)>,
    history: RichText,
    history_source: Arc<Vec<RichTextParagraph>>,
    streaming: RichText,
    code: Arc<Vec<String>>,
    live_code: Vec<String>,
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
            history: RichText::new([]),
            history_source: Arc::default(),
            streaming: RichText::new([]),
            code: Arc::default(),
            live_code: Vec::new(),
        }
    }

    pub(super) fn update(&mut self, client: &ClientState) {
        let chat = client.selected.as_ref().map(|chat| chat.id.clone());
        let key = (chat.clone(), client.state.sequence);
        if self.key.as_ref() == Some(&key) {
            return;
        }
        if self.key.as_ref().is_none_or(|previous| previous.0 != chat) {
            self.history_source = Arc::default();
            self.history = RichText::new([]);
            self.streaming = RichText::new([]);
            self.code = Arc::default();
            self.live_code.clear();
            self.applied = self.generation + 1;
        }
        self.key = Some(key);
        self.generation += 1;
        _ = self.requests.send(Work {
            generation: self.generation,
            chat,
            active: matches!(
                client.state.status,
                TurnStatus::Running | TurnStatus::Waiting { .. }
            ),
            messages: client.state.messages.clone(),
        });
    }

    pub(super) fn apply(&mut self, output: Baked) {
        if output.generation < self.applied {
            return;
        }
        self.applied = output.generation;
        if !Arc::ptr_eq(&self.history_source, &output.history) {
            self.history = RichText::new(output.history.iter().cloned());
            self.history_source = output.history;
        }
        self.streaming = RichText::new(output.streaming);
        self.code = output.code;
        self.live_code = output.live_code;
    }

    pub(super) fn code_blocks(&self) -> impl DoubleEndedIterator<Item = &String> {
        self.code.iter().chain(self.live_code.iter())
    }

    pub(super) fn view(&self) -> View {
        StackPanel::new()
            .spacing(12.0)
            .children((
                rich_text(self.history.clone()).automation_id("transcript"),
                rich_text(self.streaming.clone()).automation_name("Current reply"),
            ))
            .into()
    }
}

fn rich_text(paragraphs: RichText) -> RichTextBlock {
    RichTextBlock::new()
        .font_size(15.0)
        .is_text_selection_enabled(true)
        .text_wrapping(TextWrapping::Wrap)
        .paragraphs(paragraphs)
}

fn render(role: Role, text: &str, code_blocks: &mut Vec<String>) -> Vec<RichTextParagraph> {
    let name = match role {
        Role::User => "You",
        Role::Assistant => "Agent",
        Role::Tool => "Tool activity",
        Role::System => "Status",
    };
    let heading = |label: &str| {
        RichTextInline::Run(RichTextRun {
            text: label.to_owned(),
            is_bold: true,
            is_italic: false,
        })
    };
    let mut paragraphs = vec![RichTextParagraph::new([heading(name)])];
    if role != Role::Assistant {
        paragraphs.push(RichTextParagraph::new([plain(text)]));
        paragraphs.push(RichTextParagraph::default());
        return paragraphs;
    }
    let mut inlines = Vec::new();
    let mut bold = 0u32;
    let mut italic = 0u32;
    let mut lists = Vec::new();
    let mut link: Option<(String, String)> = None;
    let mut code: Option<String> = None;
    for event in Parser::new(text) {
        match event {
            Event::Start(Tag::Strong | Tag::Heading { .. }) => bold += 1,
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
            Event::Start(Tag::CodeBlock(_)) => code = Some(String::new()),
            Event::End(TagEnd::CodeBlock) => {
                if let Some(code) = code.take() {
                    for (i, line) in code.lines().enumerate() {
                        if i > 0 {
                            inlines.push(RichTextInline::LineBreak);
                        }
                        inlines.push(plain(line));
                    }
                    code_blocks.push(code);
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
    paragraphs
}

fn plain(text: impl Into<String>) -> RichTextInline {
    RichTextInline::Run(RichTextRun::plain(text))
}

fn end_paragraph(paragraphs: &mut Vec<RichTextParagraph>, inlines: &mut Vec<RichTextInline>) {
    if !inlines.is_empty() {
        paragraphs.push(RichTextParagraph::new(std::mem::take(inlines)));
    }
}
