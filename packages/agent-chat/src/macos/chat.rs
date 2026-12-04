//! Native macOS conversation view. The editor and transcript outlive worker updates.
#[path = "chat/activity.rs"]
mod activity;
#[expect(
    unsafe_code,
    reason = "registering the typed NSTextViewDelegate with Objective-C"
)]
#[path = "chat/editor.rs"]
mod editor;
#[expect(
    unsafe_code,
    reason = "AppKit delivers native slider keyboard events using Objective-C selectors"
)]
#[path = "chat/effort_slider.rs"]
mod effort_slider;
#[path = "chat/markdown.rs"]
mod markdown;
#[expect(
    unsafe_code,
    reason = "NSTextView sends paste and drag actions through Objective-C selectors"
)]
#[path = "chat/media.rs"]
mod media;
#[path = "chat/options.rs"]
mod options;
#[expect(
    unsafe_code,
    reason = "typed main-thread NSPopover delegate and NSObject initialization"
)]
#[path = "chat/popover_focus.rs"]
mod popover_focus;
#[expect(
    unsafe_code,
    reason = "TextKit line geometry and main-thread AppKit notification observer"
)]
#[path = "chat/reading.rs"]
mod reading;
#[path = "chat/session_controls.rs"]
mod session_controls;
#[path = "chat/suggestions.rs"]
mod suggestions;
#[path = "chat/transcript.rs"]
mod transcript;
#[path = "chat/usage.rs"]
mod usage;

use super::controls::{bind, button, column, inset, label, row};
use agent_chat_client::{ClientState, Intent};
use agent_chat_protocol::{
    Action, ChatCommand, ChatId, CommandId, ControlAction, DecisionId, Draft, PendingDecision,
    PromptPart, SessionCapabilities, TurnId, TurnStatus,
};
use objc2::{
    MainThreadMarker, MainThreadOnly,
    rc::{Retained, Weak},
};
use objc2_app_kit::{
    NSAccessibility, NSAutoresizingMaskOptions, NSBorderType, NSBox, NSBoxType, NSButton, NSColor,
    NSFont, NSLayoutConstraintOrientation, NSMenu, NSMenuItem, NSPopUpButton, NSScrollView,
    NSStackView, NSTextField, NSTextInputClient, NSTextView, NSTitlePosition, NSView,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use std::{cell::RefCell, rc::Rc};
use transcript::Transcript;
#[expect(
    unsafe_code,
    reason = "TextKit calls a typed Objective-C link delegate for inline disclosures"
)]
#[path = "chat/disclosure.rs"]
mod disclosure;
#[path = "chat/patches.rs"]
mod patches;

type SendIntent = Rc<dyn Fn(Intent)>;
type Notice = Rc<dyn Fn(String)>;
#[derive(PartialEq)]
struct ChatMenuKey {
    id: ChatId,
    title: String,
    pinned: bool,
    archived: bool,
    can_fork: bool,
    checkpoints: Vec<u64>,
    messages: Vec<u64>,
}

#[derive(Default)]
struct Target {
    recovery: Option<(u64, String, bool)>,
    chat: Option<ChatId>,
    active: bool,
    ready: bool,
    decision: Option<DecisionId>,
    submitted: Option<String>,
    parts: Vec<PromptPart>,
    capabilities: SessionCapabilities,
    turn: Option<String>,
    stoppable_turn: Option<TurnId>,
    queue_paused: bool,
    edited: bool,
}

impl Target {
    fn command(&mut self, action: Action) -> Option<Intent> {
        if self.recovery.as_ref().is_some_and(|r| r.2)
            && matches!(
                action,
                Action::Send { .. }
                    | Action::Submit { .. }
                    | Action::Control {
                        control: ControlAction::Compact
                    }
            )
        {
            return None;
        }
        let applies = match &action {
            Action::Send { text } => !self.active && !text.trim().is_empty(),
            Action::Stop => self.active,
            Action::StopTurn { turn_id } => self.stoppable_turn.as_ref() == Some(turn_id),
            Action::ResumeQueue => self.queue_paused,
            Action::Answer { decision_id, .. } | Action::Reply { decision_id, .. } => {
                self.decision.as_ref() == Some(decision_id)
            }
            Action::Submit { parts } => !self.active && !parts.is_empty(),
            Action::Enqueue { parts } => self.active && !parts.is_empty(),
            Action::EditQueued { parts, .. } => !parts.is_empty(),
            Action::Steer { turn_id, parts } => {
                self.active
                    && self.capabilities.steer
                    && self.turn.as_ref() == Some(turn_id)
                    && !parts.is_empty()
            }
            Action::Control {
                control: ControlAction::SetOption { id, value },
            } => self.capabilities.options.iter().any(|o| {
                &o.id == id && &o.value != value && o.choices.iter().any(|c| &c.id == value)
            }),
            Action::RemoveQueued { .. } | Action::Control { .. } => true,
        };
        if !self.ready || !applies {
            return None;
        }
        let chat = self.chat.clone()?;
        self.ready = false;
        Some(Intent::Command(
            chat,
            ChatCommand {
                id: CommandId::new(),
                action,
            },
        ))
    }
}

fn parts(text: &str, attached: &[PromptPart]) -> Vec<PromptPart> {
    let mut parts = Vec::new();
    if !text.trim().is_empty() {
        parts.push(PromptPart::Text { text: text.into() });
    }
    parts.extend_from_slice(attached);
    parts
}
fn save_draft(target: &Target, text: &NSTextView, send: &SendIntent) {
    if let Some(chat) = target.chat.as_ref() {
        send(Intent::SaveDraft(
            chat.clone(),
            Draft {
                text: text.string().to_string(),
                parts: target.parts.clone(),
            },
        ));
    }
}

fn identify(view: &NSView, id: &str, label: &str) {
    view.setAccessibilityIdentifier(Some(&NSString::from_str(id)));
    view.setAccessibilityLabel(Some(&NSString::from_str(label)));
}

fn fill_width(parent: &NSStackView, child: &NSView, inset: f64) {
    parent.addArrangedSubview(child);
    child
        .widthAnchor()
        .constraintEqualToAnchor_constant(&parent.widthAnchor(), -2.0 * inset)
        .setActive(true);
}

#[expect(
    unsafe_code,
    reason = "the NSTextView frame initializer owns its TextKit container"
)]
fn text_area(
    mtm: MainThreadMarker,
    receive: Option<media::Receive>,
) -> (Retained<NSScrollView>, Retained<NSTextView>) {
    let frame = NSRect::new(NSPoint::new(0., 0.), NSSize::new(320., 68.));
    let editable = receive.is_some();
    let scroll = if editable {
        editor::scroll(mtm, frame)
    } else {
        NSScrollView::initWithFrame(NSScrollView::alloc(mtm), frame)
    };
    let text = if let Some(receive) = receive {
        media::composer(mtm, frame, receive)
    } else {
        NSTextView::initWithFrame(NSTextView::alloc(mtm), frame)
    };
    scroll.setHasVerticalScroller(true);
    scroll.setAutohidesScrollers(true);
    scroll.setBorderType(NSBorderType::NoBorder);
    if editable {
        scroll.setDrawsBackground(false);
        text.setDrawsBackground(false);
    }
    text.setEditable(editable);
    text.setSelectable(true);
    text.setRichText(!editable);
    text.setImportsGraphics(false);
    text.setAllowsUndo(editable);
    text.setFont(Some(&NSFont::systemFontOfSize(NSFont::systemFontSize())));
    text.setTextColor(Some(&NSColor::textColor()));
    text.setTextContainerInset(if editable {
        NSSize::new(0., 5.)
    } else {
        NSSize::new(17., 14.)
    });
    text.setVerticallyResizable(true);
    text.setHorizontallyResizable(false);
    text.setMinSize(NSSize::new(0., 0.));
    text.setMaxSize(NSSize::new(f64::MAX, f64::MAX));
    text.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable);
    // SAFETY: initWithFrame creates and owns the text system; this code never
    // replaces its text container. Configuration occurs on the main thread.
    if let Some(container) = unsafe { text.textContainer() } {
        container.setContainerSize(NSSize::new(frame.size.width, f64::MAX));
        container.setWidthTracksTextView(true);
    }
    scroll.setDocumentView(Some(&text));
    if editable {
        editor::resize(&text);
    }
    (scroll, text)
}

pub(super) struct ChatPanel {
    pub(super) view: Retained<NSView>,
    mtm: MainThreadMarker,
    send: SendIntent,
    notice: Notice,
    target: Rc<RefCell<Target>>,
    pub(super) subtitle: String,
    measure: Retained<objc2_app_kit::NSLayoutConstraint>,
    session: Rc<session_controls::Session>,
    usage: Rc<usage::Usage>,
    project: Retained<NSTextField>,
    auxiliary: Retained<NSStackView>,
    attachments: Retained<NSPopUpButton>,
    chips: Retained<NSScrollView>,
    manage: Retained<NSPopUpButton>,
    queue: Retained<NSPopUpButton>,
    steer: Retained<NSButton>,
    steer_action: Rc<dyn Fn()>,
    activity: Rc<activity::Inspector>,
    suggestions: Rc<suggestions::Suggestions>,
    positions: Rc<RefCell<Vec<(u64, objc2_foundation::NSRange)>>>,
    menus: Option<(SessionCapabilities, Vec<PromptPart>)>,
    queued_items: Vec<agent_chat_protocol::QueuedPrompt>,
    queue_paused: bool,
    meta: Option<ChatMenuKey>,
    transcript: Transcript,
    reading: reading::Reading,
    _disclosure: Option<Retained<disclosure::Delegate>>,
    history: Retained<NSTextView>,
    scroll: Retained<NSScrollView>,
    composer: Retained<NSTextView>,
    _delegate: Retained<editor::ComposerDelegate>,
    send_button: Retained<NSButton>,
    send_width: Retained<objc2_app_kit::NSLayoutConstraint>,
    stop_button: Retained<NSButton>,
    recover: Retained<NSButton>,
    decision_area: Retained<NSStackView>,
    decision: Option<PendingDecision>,
    decision_controls: Vec<Retained<NSButton>>,
}

impl ChatPanel {
    pub(super) fn checkpoint_draft(&self) -> (Draft, bool) {
        let target = self.target.borrow();
        (
            Draft {
                text: self.composer.string().to_string(),
                parts: target.parts.clone(),
            },
            target.edited,
        )
    }
    pub(super) fn checkpoint_reading(&self) -> agent_chat_client::ReadingPosition {
        let Some((index, vertical_offset)) = self.reading_anchor() else {
            return Default::default();
        };
        if index == self.history.string().length() {
            return Default::default();
        }
        self.transcript
            .locate(index)
            .map_or_else(Default::default, |(sequence, utf16_offset)| {
                agent_chat_client::ReadingPosition::Event {
                    sequence,
                    utf16_offset,
                    vertical_offset,
                }
            })
    }
    pub(super) fn resume_reading(&self, position: &agent_chat_client::ReadingPosition) {
        if let agent_chat_client::ReadingPosition::Event {
            sequence,
            utf16_offset,
            vertical_offset,
        } = position
            && let Some(index) = self.transcript.index((*sequence, *utf16_offset))
        {
            self.view.layoutSubtreeIfNeeded();
            self.restore_reading_anchor(Some((index, *vertical_offset)));
        }
    }
    pub(super) fn inspector_view(&self) -> &NSStackView {
        &self.activity.view
    }
    pub(super) fn actions_control(&self) -> &NSPopUpButton {
        &self.manage
    }
    pub(super) fn row_menu(
        &self,
        menu: &NSMenu,
        anchor: &Retained<NSView>,
        id: &ChatId,
        title: &str,
        pinned: bool,
        archived: bool,
    ) {
        options::management_items(
            menu,
            Weak::from_retained(anchor),
            id,
            title,
            pinned,
            archived,
            &self.send,
        );
    }
    pub(super) fn inspect_sequence(&self, sequence: u64) {
        self.activity.reveal(sequence);
    }
    pub(super) fn on_inspector_jump(&self, jump: Rc<dyn Fn(u64)>) {
        self.activity.on_jump(jump);
    }
    pub(super) fn adjust_measure(&self, width: f64) {
        if width <= 0. {
            return;
        }
        let margin = if width < 600. { 16. } else { 24. };
        let measure = (width - 2. * margin).clamp(1., 680.);
        if self.measure.constant() != measure {
            self.measure.setConstant(measure);
        }
        self.adapt_footer(width);
    }
    fn adapt_footer(&self, width: f64) {
        let narrow = width < 530.;
        self.session.adapt(
            narrow,
            &self.queue,
            &self.steer,
            self.target.borrow().active
                && self.target.borrow().capabilities.steer
                && self.target.borrow().turn.is_some(),
            &self.steer_action,
        );
        self.auxiliary.setHidden(
            self.recover.isHidden() && self.queue.isHidden() && self.suggestions.menu.isHidden(),
        );
    }
    #[cfg(test)]
    pub(super) fn model_popover(&self) -> &objc2_app_kit::NSPopover {
        &self.session.panel.popover
    }
    #[cfg(test)]
    pub(super) fn usage_popover(&self) -> &objc2_app_kit::NSPopover {
        &self.usage.panel.popover
    }
    pub(super) fn reading_anchor(&self) -> Option<(usize, f64)> {
        reading::finish_layout(&self.history);
        let length = self.history.string().length();
        if length == 0 {
            return None;
        }
        if reading::at_end(&self.history, &self.scroll) {
            return Some((length, 0.));
        }
        let top = self.scroll.documentVisibleRect().origin.y;
        let index = self
            .history
            .characterIndexForInsertionAtPoint(NSPoint::new(
                self.history.textContainerOrigin().x + 6.,
                top + 1.,
            ))
            .min(length - 1);
        reading::line(&self.history, index).map(|line| (index, line.origin.y - top))
    }
    pub(super) fn restore_reading_anchor(&self, anchor: Option<(usize, f64)>) {
        let Some((index, offset)) = anchor else {
            return;
        };
        if index == self.history.string().length() {
            reading::scroll_y(&self.scroll, self.history.bounds().size.height);
        } else {
            reading::finish_layout(&self.history);
            if let Some(line) = reading::line(&self.history, index) {
                reading::scroll_y(&self.scroll, line.origin.y - offset);
            }
        }
    }
    pub(super) fn enable_disclosure(&mut self, clicked: impl Fn(u64) + 'static) {
        self._disclosure = Some(disclosure::Delegate::install(&self.history, clicked));
    }
    pub(super) fn toggle_disclosure(&mut self, sequence: u64) {
        self.transcript.toggle(sequence);
    }
    pub(super) fn new(mtm: MainThreadMarker, send: SendIntent, notice: Notice) -> Self {
        let root = column(mtm, 0.);
        identify(&root, "chat.reading", "Conversation");
        let view = NSView::new(mtm);
        view.addSubview(&root);
        root.setTranslatesAutoresizingMaskIntoConstraints(false);
        root.centerXAnchor()
            .constraintEqualToAnchor(&view.centerXAnchor())
            .setActive(true);
        root.topAnchor()
            .constraintEqualToAnchor(&view.topAnchor())
            .setActive(true);
        root.bottomAnchor()
            .constraintEqualToAnchor(&view.bottomAnchor())
            .setActive(true);
        // The split view owns the column width. Reading and composing share its
        // measured viewport without contributing a minimum to the window itself.
        let measure = root.widthAnchor().constraintEqualToConstant(680.);
        measure.setActive(true);
        let target = Rc::new(RefCell::new(Target::default()));
        let positions: Rc<RefCell<Vec<(u64, objc2_foundation::NSRange)>>> = Default::default();
        let (scroll, history) = text_area(mtm, None);
        scroll.setDrawsBackground(false);
        history.setDrawsBackground(false);
        history.setTextContainerInset(NSSize::new(0., 22.));
        history.setUsesFindBar(true);
        history.setIncrementalSearchingEnabled(true);
        identify(&history, "chat.transcript", "Conversation transcript");
        let activity = activity::Inspector::new(mtm, target.clone(), send.clone(), {
            let positions = positions.clone();
            let text = history.clone();
            Rc::new(move |seq| {
                if let Some((_, range)) = positions.borrow().iter().find(|(s, _)| *s == seq) {
                    text.setSelectedRange(*range);
                    text.scrollRangeToVisible(*range);
                    text.showFindIndicatorForRange(*range);
                }
            })
        });
        let manage = options::menu(mtm, "Conversation", "chat.manage");
        manage.setImagePosition(objc2_app_kit::NSCellImagePosition::ImageOnly);
        manage.setControlSize(objc2_app_kit::NSControlSize::Regular);
        manage.setBordered(false);
        manage.setAccessibilityLabel(Some(&NSString::from_str("Conversation actions")));
        manage.setToolTip(Some(&NSString::from_str("Conversation actions")));
        fill_width(&root, &scroll, 0.);
        let decision_area = column(mtm, 7.);
        let reading = reading::Reading::new(mtm, &root, &history, &scroll, &decision_area);
        decision_area.setHidden(true);
        let outer = column(mtm, 0.);
        outer.setEdgeInsets(objc2_foundation::NSEdgeInsets {
            top: 8.,
            left: 0.,
            bottom: 14.,
            right: 0.,
        });
        let surface = NSBox::new(mtm);
        surface.setBoxType(NSBoxType::Custom);
        surface.setTitlePosition(NSTitlePosition::NoTitle);
        surface.setCornerRadius(11.);
        surface.setBorderWidth(1.);
        surface.setBorderColor(&NSColor::separatorColor());
        surface.setFillColor(&NSColor::textBackgroundColor());
        surface.setContentViewMargins(NSSize::ZERO);
        identify(&surface, "chat.composer.surface", "Message composer");
        let bottom = column(mtm, 4.);
        inset(&bottom, 5.);
        surface.setContentView(Some(&bottom));
        fill_width(&outer, &surface, 0.);
        let chips = NSScrollView::new(mtm);
        chips.setHasHorizontalScroller(true);
        chips.setAutohidesScrollers(true);
        chips.setDrawsBackground(false);
        chips.setBorderType(NSBorderType::NoBorder);
        chips
            .heightAnchor()
            .constraintEqualToConstant(30.)
            .setActive(true);
        chips.setHidden(true);
        identify(
            &chips,
            "chat.composer.attachments",
            "Attached files and workspace references",
        );
        fill_width(&bottom, &chips, 5.);
        let top = row(mtm, 5.);
        let attachments = options::menu(mtm, "Add", "chat.insert");
        session_controls::hide_menu_arrow(&attachments);
        attachments.setBordered(false);
        attachments.setToolTip(Some(&NSString::from_str(
            "Add files, references or commands",
        )));
        attachments
            .widthAnchor()
            .constraintEqualToConstant(27.)
            .setActive(true);
        top.addArrangedSubview(&attachments);
        let session = session_controls::Session::new(mtm, target.clone(), send.clone());
        let usage = usage::Usage::new(mtm, send.clone());
        let queue = options::menu(mtm, "Queued", "chat.queue");
        let auxiliary = row(mtm, 6.);
        auxiliary.addArrangedSubview(&queue);
        let receive = {
            let target = target.clone();
            let send = send.clone();
            let notice = notice.clone();
            Rc::new(move |media| {
                let current = target.borrow();
                let Some(chat) = current.chat.clone() else {
                    return;
                };
                if current.capabilities.attachments.is_empty() {
                    drop(current);
                    notice("This agent does not accept file attachments.".into());
                    return;
                }
                drop(current);
                match media {
                    media::Media::File(path) => send(Intent::Upload(chat, path)),
                    media::Media::Bytes(name, data) => send(Intent::UploadData(chat, name, data)),
                    media::Media::Error(e) => notice(e),
                }
            })
        };
        let (composer_scroll, composer) = text_area(mtm, Some(receive));
        session.panel.focus.assign(&composer);
        usage.panel.focus.assign(&composer);
        identify(&composer_scroll, "chat.composer.scroll", "Message editor");
        top.addArrangedSubview(&composer_scroll);
        composer_scroll.setContentHuggingPriority_forOrientation(
            1.,
            NSLayoutConstraintOrientation::Horizontal,
        );
        composer_scroll.setContentCompressionResistancePriority_forOrientation(
            200.,
            NSLayoutConstraintOrientation::Horizontal,
        );
        let suggestions =
            suggestions::Suggestions::new(mtm, &composer, target.clone(), send.clone());
        auxiliary.addArrangedSubview(&suggestions.menu);
        identify(&composer, "chat.composer", "Message your agent");
        composer.setToolTip(Some(&NSString::from_str(
            "Return sends. Shift-Return inserts a new line.",
        )));
        let submit: Rc<dyn Fn()> = {
            let (target, composer, send) = (target.clone(), composer.clone(), send.clone());
            Rc::new(move || {
                if composer.hasMarkedText() {
                    return;
                }
                let text = composer.string().to_string();
                let intent = {
                    let mut target = target.borrow_mut();
                    let parts = parts(&text, &target.parts);
                    let action = if target.active {
                        Action::Enqueue { parts }
                    } else if target.parts.is_empty() {
                        Action::Send { text: text.clone() }
                    } else {
                        Action::Submit { parts }
                    };
                    let intent = target.command(action);
                    if intent.is_some() {
                        target.submitted = Some(text);
                    }
                    intent
                };
                if let Some(intent) = intent {
                    send(intent);
                }
            })
        };
        let send_button = button(mtm, "Send", {
            let submit = submit.clone();
            move || submit()
        });
        identify(&send_button, "chat.send", "Send message");
        session_controls::symbol_button(&send_button, "arrow.up.circle.fill", "Send message");
        send_button.setBordered(false);
        send_button.setContentTintColor(Some(&NSColor::controlAccentColor()));
        send_button.setImageScaling(objc2_app_kit::NSImageScaling::ScaleProportionallyUpOrDown);
        let send_width = send_button.widthAnchor().constraintEqualToConstant(28.);
        send_width.setActive(true);
        send_button
            .heightAnchor()
            .constraintEqualToConstant(28.)
            .setActive(true);
        let stop_button = button(mtm, "Stop", {
            let (target, send) = (target.clone(), send.clone());
            move || {
                let mut target = target.borrow_mut();
                let intent = target
                    .stoppable_turn
                    .clone()
                    .and_then(|turn_id| target.command(Action::StopTurn { turn_id }));
                if let Some(intent) = intent {
                    drop(target);
                    send(intent);
                }
            }
        });
        identify(&stop_button, "chat.stop", "Stop response");
        session_controls::symbol_button(&stop_button, "stop.circle", "Stop response");
        stop_button.setBordered(false);
        let recover = button(mtm, "Review Recovery…", {
            let (target, send, composer) = (target.clone(), send.clone(), composer.clone());
            move || {
                let current = target.borrow();
                let Some((seq, reason, uncertain)) = current.recovery.clone() else {
                    return;
                };
                let Some(chat) = current.chat.clone() else {
                    return;
                };
                drop(current);
                let Some(owner) = composer.window().filter(|w| w.attachedSheet().is_none()) else {
                    return;
                };
                let alert = objc2_app_kit::NSAlert::new(mtm);
                alert.setMessageText(&NSString::from_str(if uncertain {
                    "Review uncertain delivery"
                } else {
                    "Review interruption"
                }));
                let detail = if uncertain {
                    format!(
                        "{reason}\n\nCheck the provider or workspace to see what happened before sending more work. Resolving this item does not repeat the operation."
                    )
                } else {
                    reason
                };
                alert.setInformativeText(&NSString::from_str(&detail));
                alert.addButtonWithTitle(&NSString::from_str("Cancel"));
                alert.addButtonWithTitle(&NSString::from_str("Mark Resolved"));
                let send = send.clone();
                alert.beginSheetModalForWindow_completionHandler(
                    &owner,
                    Some(&block2::RcBlock::new(move |r| {
                        if r == objc2_app_kit::NSAlertSecondButtonReturn {
                            send(Intent::ResolveRecovery(chat.clone(), seq));
                        }
                    })),
                );
            }
        });
        identify(&recover, "chat.recovery", "Review recovery");
        recover.setHidden(true);
        let steer_action: Rc<dyn Fn()> = {
            let target = target.clone();
            let send = send.clone();
            let editor = composer.clone();
            Rc::new(move || {
                if editor.hasMarkedText() {
                    return;
                }
                let text = editor.string().to_string();
                let intent = {
                    let mut t = target.borrow_mut();
                    let Some(turn_id) = t.turn.clone() else {
                        return;
                    };
                    let parts = parts(&text, &t.parts);
                    let i = t.command(Action::Steer { turn_id, parts });
                    if i.is_some() {
                        t.submitted = Some(text);
                    }
                    i
                };
                if let Some(i) = intent {
                    send(i);
                }
            })
        };
        let steer = button(mtm, "Steer", {
            let action = steer_action.clone();
            move || action()
        });
        identify(&steer, "chat.steer", "Steer current turn");
        top.addArrangedSubview(&stop_button);
        auxiliary.addArrangedSubview(&recover);
        top.addArrangedSubview(&steer);
        top.addArrangedSubview(&send_button);
        fill_width(&bottom, &top, 5.);
        fill_width(&outer, &auxiliary, 0.);
        let footer = row(mtm, 7.);
        identify(&footer, "chat.composer.footer", "Conversation settings");
        let project = label(mtm, "");
        identify(&project, "chat.project", "Project");
        project.setFont(Some(&NSFont::systemFontOfSize(
            NSFont::smallSystemFontSize(),
        )));
        project.setTextColor(Some(&NSColor::secondaryLabelColor()));
        project.setLineBreakMode(objc2_app_kit::NSLineBreakMode::ByTruncatingTail);
        project.setContentHuggingPriority_forOrientation(
            1.,
            NSLayoutConstraintOrientation::Horizontal,
        );
        project.setContentCompressionResistancePriority_forOrientation(
            180.,
            NSLayoutConstraintOrientation::Horizontal,
        );
        footer.addArrangedSubview(&project);
        footer.addArrangedSubview(&session.model);
        footer.addArrangedSubview(&usage.button);
        footer.addArrangedSubview(&session.mode);
        footer.addArrangedSubview(&session.more);
        fill_width(&outer, &footer, 0.);
        outer.setSpacing(4.);
        fill_width(&root, &outer, 0.);
        let changed = {
            let suggestions = suggestions.clone();
            let session = session.clone();
            let auxiliary = auxiliary.clone();
            let queue = queue.clone();
            let recover = recover.clone();
            let (button, target, composer, send, steer) = (
                send_button.clone(),
                target.clone(),
                composer.clone(),
                send.clone(),
                steer.clone(),
            );
            Rc::new(move || {
                editor::resize(&composer);
                let mut target = target.borrow_mut();
                target.edited = true;
                let valid = target.ready
                    && !target.recovery.as_ref().is_some_and(|r| r.2)
                    && (!composer.string().to_string().trim().is_empty()
                        || !target.parts.is_empty());
                button.setEnabled(valid);
                steer.setEnabled(valid && target.active && target.turn.is_some());
                session.steer_enabled(steer.isEnabled());
                if !composer.hasMarkedText() {
                    save_draft(&target, &composer, &send);
                }
                drop(target);
                suggestions.changed();
                auxiliary.setHidden(
                    recover.isHidden() && queue.isHidden() && suggestions.menu.isHidden(),
                );
            })
        };
        let delegate = editor::ComposerDelegate::install(mtm, &composer, changed, submit, {
            let s = suggestions.clone();
            Rc::new(move || s.complete())
        });
        Self {
            view,
            mtm,
            send,
            notice,
            target,
            measure,
            subtitle: String::new(),
            session,
            usage,
            project,
            auxiliary,
            attachments,
            chips,
            manage,
            queue,
            steer,
            steer_action,
            activity,
            positions,
            suggestions,
            menus: None,
            queued_items: Vec::new(),
            queue_paused: false,
            meta: None,
            transcript: Transcript::default(),
            reading,
            _disclosure: None,
            history,
            scroll,
            composer,
            _delegate: delegate,
            send_button,
            send_width,
            stop_button,
            recover,
            decision_area,
            decision: None,
            decision_controls: Vec::new(),
        }
    }

    pub(super) fn accepted(&self, submitted: &str) {
        if self.target.borrow_mut().submitted.take().as_deref() == Some(submitted)
            && !self.composer.hasMarkedText()
            && self.composer.string().to_string() == submitted
        {
            self.composer.setString(&NSString::from_str(""));
            editor::resize(&self.composer);
            self.send_button.setEnabled(false);
            save_draft(&self.target.borrow(), &self.composer, &self.send);
        }
    }

    #[expect(
        unsafe_code,
        reason = "performTextFinderAction: requires an NSMenuItem with an NSTextFinderAction tag"
    )]
    pub(super) fn find(&self, sender: &NSMenuItem) {
        if let Some(window) = self.history.window() {
            window.makeFirstResponder(Some(&self.history));
        }
        // SAFETY: the menu installs only items tagged with AppKit's documented find actions.
        unsafe {
            self.history.performTextFinderAction(Some(sender));
        }
    }

    pub(super) fn update(&mut self, state: &ClientState) {
        let chat_id = state.selected.as_ref().map(|c| c.id.clone());
        let active = matches!(
            state.state.status,
            TurnStatus::Running | TurnStatus::Waiting { .. }
        );
        let ready = state.online && !state.busy && !state.retry && chat_id.is_some();
        let (reset, commands_changed) = {
            let mut target = self.target.borrow_mut();
            let reset = target.chat != chat_id;
            let commands_changed =
                target.capabilities.commands != state.state.capabilities.commands;
            if reset {
                target.submitted = None;
                target.edited = false;
                target.parts.clone_from(&state.draft_parts);
            }
            target.chat = chat_id;
            target.active = active;
            target.recovery =
                state
                    .state
                    .recovery_sequence
                    .and_then(|seq| match &state.state.status {
                        TurnStatus::Interrupted { reason } => Some((seq, reason.clone(), false)),
                        TurnStatus::Unconfirmed { reason } => Some((seq, reason.clone(), true)),
                        _ => None,
                    });
            target.decision = state.state.pending.as_ref().map(|d| d.id.clone());
            target.ready = ready;
            target.turn.clone_from(&state.state.provider_turn);
            target.stoppable_turn = state.stoppable_turn().cloned();
            target.queue_paused = state.state.queue_paused;
            target.capabilities.clone_from(&state.state.capabilities);
            (reset, commands_changed)
        };
        if reset {
            self.composer.setString(&NSString::from_str(&state.draft));
            editor::resize(&self.composer);
        }
        self.suggestions
            .received(&state.file_query, &state.files, reset);
        if commands_changed {
            self.suggestions.changed();
        }
        let chat = state.selected.as_ref();
        let provider = chat.map(|c| c.provider_id.as_str()).unwrap_or("");
        let agent = state
            .host
            .as_ref()
            .and_then(|h| h.providers.iter().find(|p| p.id == provider))
            .map(|p| p.name.as_str())
            .unwrap_or(provider);
        let mut status = agent_chat_client::work_label(
            state.state.work_state(),
            state.state.active_children(),
            state.state.active_commands(),
        );
        if let Some(decision) = &state.state.pending {
            status.push_str(&format!(" · {}", decision.kind.label()));
        }
        if !state.online {
            status.push_str(" · Host offline");
        }
        let project = state
            .host
            .as_ref()
            .and_then(|host| {
                let id = &chat?.project_id;
                host.projects
                    .iter()
                    .find(|project| &project.id == id)
                    .map(|project| project.name.as_str())
            })
            .unwrap_or_else(|| state.host.as_ref().map_or("", |host| host.name.as_str()));
        self.project.setStringValue(&NSString::from_str(project));
        self.project.setToolTip(Some(&NSString::from_str(project)));
        self.project
            .setAccessibilityLabel(Some(&NSString::from_str(&format!("Project, {project}"))));
        self.usage.update(state, provider);
        if reset {
            self.session.panel.dismiss_for_switch();
            self.usage.panel.dismiss_for_switch();
        }
        self.subtitle = if project.is_empty() {
            status.to_owned()
        } else {
            format!("{project} · {status}")
        };
        let mut session_info = agent.to_owned();
        if let Some((used, total)) = state.state.context {
            let count = |value| {
                objc2_foundation::NSNumberFormatter::localizedStringFromNumber_numberStyle(
                    &objc2_foundation::NSNumber::new_u64(value),
                    objc2_foundation::NSNumberFormatterStyle::DecimalStyle,
                )
            };
            let used = count(used);
            if let Some(total) = total.filter(|t| *t > 0) {
                session_info.push_str(&format!(" · Context {used} / {} tokens", count(total)));
            } else {
                session_info.push_str(&format!(" · {used} context tokens"));
            }
        }
        if reset || self.decision != state.state.pending {
            self.set_decision(state.state.pending.clone());
        }
        let response_height = if self.decision.is_some() {
            self.decision_area.fittingSize().height.max(24.)
        } else {
            0.
        };
        let ranges = self.transcript.present(
            &self.history,
            &self.scroll,
            &state.state,
            agent,
            reset,
            response_height,
        );
        self.positions.replace(ranges);
        self.reading.update(self.transcript.request_range());
        self.activity.update(
            &state.state.activity,
            &state.state.activity_sequences,
            &state.state.turn_patches,
            reset,
        );
        self.activity.update_worker(state);
        let cap = &state.state.capabilities;
        let attached = self.target.borrow().parts.clone();
        if reset
            || self
                .menus
                .as_ref()
                .is_none_or(|(before, parts)| before != cap || parts != &attached)
        {
            self.session.configure(cap);
            options::chips(
                self.mtm,
                &self.chips,
                &self.composer,
                &self.target,
                &self.send,
            );
            options::insert(
                self.mtm,
                &self.attachments,
                &self.composer,
                &self.target,
                &self.send,
                &self.notice,
            );
            self.menus = Some((cap.clone(), attached));
        }
        if reset
            || self.queued_items != state.state.queue
            || self.queue_paused != state.state.queue_paused
        {
            options::queue(
                self.mtm,
                &self.queue,
                &state.state.queue,
                state.state.queue_paused,
                &self.target,
                &self.send,
                &self.composer,
            );
            self.queued_items.clone_from(&state.state.queue);
            self.queue_paused = state.state.queue_paused;
        }
        if let Some(chat) = chat {
            let pinned = state.selected_pinned;
            let archived = state.selected_archived;
            let signature = ChatMenuKey {
                id: chat.id.clone(),
                title: chat.title.clone(),
                pinned,
                archived,
                can_fork: cap.fork,
                checkpoints: state.state.checkpoints.clone(),
                messages: state.state.message_sequences.clone(),
            };
            if reset || self.meta.as_ref() != Some(&signature) {
                options::manage(
                    self.mtm,
                    &self.manage,
                    &chat.id,
                    &chat.title,
                    pinned,
                    archived,
                    &self.send,
                );
                options::branches(self.mtm, &self.manage, chat, &state.state, &self.send);
                self.meta = Some(signature);
            }
            if let Some(menu) = self.manage.menu() {
                const SESSION_INFO: isize = 101;
                let item = menu.itemWithTag(SESSION_INFO).unwrap_or_else(|| {
                    menu.addItem(&NSMenuItem::separatorItem(self.mtm));
                    let item = NSMenuItem::new(self.mtm);
                    item.setTag(SESSION_INFO);
                    item.setEnabled(false);
                    menu.addItem(&item);
                    item
                });
                item.setTitle(&NSString::from_str(&session_info));
            }
        }
        for button in &self.decision_controls {
            button.setEnabled(ready);
        }
        if self.send_button.isBordered() != active {
            self.send_button.setBordered(active);
            self.send_width.setConstant(if active { 57. } else { 28. });
            if active {
                self.send_button.setImage(None);
                self.send_button
                    .setImagePosition(objc2_app_kit::NSCellImagePosition::NoImage);
                self.send_button.setTitle(&NSString::from_str("Queue"));
            } else {
                session_controls::symbol_button(
                    &self.send_button,
                    "arrow.up.circle.fill",
                    "Send message",
                );
            }
        }
        self.send_button
            .setAccessibilityLabel(Some(&NSString::from_str(if active {
                "Queue follow-up"
            } else {
                "Send message"
            })));
        self.send_button
            .setToolTip(Some(&NSString::from_str(if active {
                "Queue this message after the current turn (Return)"
            } else {
                "Send this message (Return)"
            })));
        self.composer
            .setToolTip(Some(&NSString::from_str(if active {
                "Return queues this message. Shift-Return inserts a new line."
            } else {
                "Return sends. Shift-Return inserts a new line."
            })));
        self.stop_button.setHidden(!active);
        self.stop_button
            .setEnabled(ready && state.stoppable_turn().is_some());
        let has_input = !self.composer.string().to_string().trim().is_empty()
            || !self.target.borrow().parts.is_empty();
        self.recover
            .setHidden(self.target.borrow().recovery.is_none());
        self.recover.setEnabled(ready);
        let uncertain = matches!(state.state.status, TurnStatus::Unconfirmed { .. });
        self.send_button
            .setEnabled(ready && has_input && !uncertain);
        self.steer
            .setHidden(!active || !cap.steer || state.state.provider_turn.is_none());
        self.steer.setEnabled(ready && has_input);
        self.session.enable(ready);
        self.attachments.setEnabled(state.online);
        self.manage.setEnabled(ready);
        self.queue.setEnabled(ready);
        self.adapt_footer(self.view.bounds().size.width.max(1.));
    }

    pub(super) fn restore_draft(&self, chat: &ChatId, draft: &Draft) -> bool {
        let mut target = self.target.borrow_mut();
        if target.chat.as_ref() == Some(chat) && !target.edited && !self.composer.hasMarkedText() {
            target.parts.clone_from(&draft.parts);
            self.composer.setString(&NSString::from_str(&draft.text));
            editor::resize(&self.composer);
            true
        } else {
            false
        }
    }
    pub(super) fn uploaded(&self, chat: &ChatId, file: &agent_chat_protocol::AttachmentRef) {
        let mut t = self.target.borrow_mut();
        if t.chat.as_ref() != Some(chat) {
            return;
        }
        let part = PromptPart::Attachment { file: file.clone() };
        if !t.parts.contains(&part) {
            t.parts.push(part);
            save_draft(&t, &self.composer, &self.send);
        }
    }
    pub(super) fn submitted(&self, chat: &ChatId, sent: &[PromptPart]) {
        let mut target = self.target.borrow_mut();
        if target.chat.as_ref() == Some(chat)
            && !self.composer.hasMarkedText()
            && parts(&self.composer.string().to_string(), &target.parts) == sent
        {
            self.composer.setString(&NSString::from_str(""));
            editor::resize(&self.composer);
            target.parts.clear();
            target.edited = false;
            target.submitted = None;
            save_draft(&target, &self.composer, &self.send);
        }
    }
    pub(super) fn reveal(&self, seq: u64) {
        if let Some((_, range)) = self
            .positions
            .borrow()
            .iter()
            .rev()
            .find(|(s, _)| *s <= seq)
        {
            self.history.setSelectedRange(*range);
            self.history.scrollRangeToVisible(*range);
            self.history.showFindIndicatorForRange(*range);
            if let Some(w) = self.history.window() {
                w.makeFirstResponder(Some(&self.history));
            }
        }
    }

    fn action(&self, action: Action) -> impl Fn() + 'static {
        let (target, send) = (self.target.clone(), self.send.clone());
        move || {
            let intent = target.borrow_mut().command(action.clone());
            if let Some(intent) = intent {
                send(intent);
            }
        }
    }

    fn set_decision(&mut self, decision: Option<PendingDecision>) {
        self.decision_controls.clear();
        for child in self.decision_area.arrangedSubviews().iter() {
            self.decision_area.removeArrangedSubview(&child);
            child.removeFromSuperview();
        }
        self.decision = decision;
        self.decision_area.setHidden(self.decision.is_none());
        let Some(decision) = self.decision.as_ref() else {
            return;
        };
        identify(
            &self.decision_area,
            "chat.decision.actions",
            "Response options",
        );
        let choices = row(self.mtm, 6.);
        if decision.options.len() <= 2
            && decision
                .options
                .iter()
                .all(|o| o.label.chars().count() <= 24)
        {
            for option in &decision.options {
                let action = Action::Answer {
                    decision_id: decision.id.clone(),
                    option_id: option.id.clone(),
                };
                let choice = button(self.mtm, &option.label, self.action(action));
                identify(
                    &choice,
                    &format!("chat.decision.option.{}", option.id),
                    &option.label,
                );
                choices.addArrangedSubview(&choice);
                self.decision_controls.push(choice);
            }
        } else if !decision.options.is_empty() {
            let menu = NSPopUpButton::new(self.mtm);
            let items = NSMenu::new(self.mtm);
            items.setAutoenablesItems(false);
            let add_item = |title: &str| {
                let item = NSMenuItem::new(self.mtm);
                item.setTitle(&NSString::from_str(title));
                items.addItem(&item);
            };
            add_item("Choose a response…");
            let options: Vec<_> = decision
                .options
                .iter()
                .map(|option| {
                    add_item(&option.label);
                    self.action(Action::Answer {
                        decision_id: decision.id.clone(),
                        option_id: option.id.clone(),
                    })
                })
                .collect();
            menu.setMenu(Some(&items));
            identify(&menu, "chat.decision.options", "Available responses");
            choices.addArrangedSubview(&menu);
            let accept = button(self.mtm, "Respond", {
                let notice = self.notice.clone();
                move || {
                    let index = usize::try_from(menu.indexOfSelectedItem() - 1).ok();
                    if let Some(action) = index.and_then(|i| options.get(i)) {
                        action();
                    } else {
                        notice("Choose a response first.".into());
                    }
                }
            });
            identify(&accept, "chat.decision.respond", "Respond");
            choices.addArrangedSubview(&accept);
            self.decision_controls.push(accept);
        }
        if !decision.options.is_empty() {
            self.decision_area.addArrangedSubview(&choices);
        }
        if decision.accepts_text {
            let input = NSTextField::textFieldWithString(&NSString::from_str(""), self.mtm);
            input.setPlaceholderString(Some(&NSString::from_str("Your answer")));
            identify(&input, "chat.decision.reply", "Your answer");
            let row = row(self.mtm, 6.);
            row.addArrangedSubview(&input);
            let (decision, target, send, notice) = (
                decision.clone(),
                self.target.clone(),
                self.send.clone(),
                self.notice.clone(),
            );
            let limit = decision.max_reply_chars;
            let weak_input = Weak::from_retained(&input);
            let submit = Rc::new(move || {
                let Some(input) = weak_input.load() else {
                    return;
                };
                let text = input.stringValue().to_string();
                if let Err(error) = decision.validate_reply(&text) {
                    notice(error.to_string());
                    return;
                }
                let intent = target.borrow_mut().command(Action::Reply {
                    decision_id: decision.id.clone(),
                    text,
                });
                if let Some(intent) = intent {
                    send(intent);
                }
            });
            bind(self.mtm, &input, {
                let submit = submit.clone();
                move || submit()
            });
            let accept = button(self.mtm, "Submit answer", move || submit());
            identify(&accept, "chat.decision.submit", "Submit answer");
            row.addArrangedSubview(&accept);
            fill_width(&self.decision_area, &row, 0.);
            self.decision_controls.push(accept);
            if let Some(limit) = limit {
                let hint = label(self.mtm, &format!("Up to {limit} characters"));
                hint.setTextColor(Some(&NSColor::secondaryLabelColor()));
                hint.setFont(Some(&NSFont::systemFontOfSize(
                    NSFont::smallSystemFontSize(),
                )));
                self.decision_area.addArrangedSubview(&hint);
            }
        }
    }
}
