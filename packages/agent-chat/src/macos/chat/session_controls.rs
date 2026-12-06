//! Native session controls follow the options actually negotiated for the open chat.
use super::super::controls::{bind, column, inset, label, menu_action, row};
use super::{SendIntent, Target, identify, options};
use agent_chat_protocol::{Action, ControlAction, SessionCapabilities, SessionOption};
use objc2::{
    MainThreadMarker, MainThreadOnly,
    rc::{Retained, Weak},
};
use objc2_app_kit::*;
use objc2_foundation::{NSCopying, NSRect, NSRectEdge, NSString};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Model,
    Effort,
    Mode,
    Permissions,
    Other,
}
fn role(o: &SessionOption) -> Role {
    let key = o.category.as_deref().unwrap_or(&o.id);
    match key {
        "model" => Role::Model,
        "thought_level" | "effort" | "reasoning_effort" => Role::Effort,
        "mode" | "collaborationMode" => Role::Mode,
        "permissions" | "approval" | "sandbox" | "approvalPolicy" | "approvalsReviewer"
        | "sandboxPolicy" => Role::Permissions,
        _ => Role::Other,
    }
}
fn selected(o: &SessionOption) -> &str {
    o.choices
        .iter()
        .find(|c| c.id == o.value)
        .map_or(o.value.as_str(), |c| &c.label)
}
fn first(cap: &SessionCapabilities, r: Role) -> Option<&SessionOption> {
    cap.options
        .iter()
        .find(|o| role(o) == r && !o.choices.is_empty())
}
pub(super) fn model_id(cap: &SessionCapabilities) -> Option<&str> {
    first(cap, Role::Model).map(|o| o.value.as_str())
}
fn promoted(cap: &SessionCapabilities, o: &SessionOption) -> bool {
    match role(o) {
        r @ (Role::Model | Role::Effort) => first(cap, r).is_some_and(|p| p.id == o.id),
        Role::Mode | Role::Permissions => !o.choices.is_empty(),
        Role::Other => false,
    }
}
pub(super) fn symbol(name: &str, title: &str) -> Option<Retained<NSImage>> {
    NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str(name),
        Some(&NSString::from_str(title)),
    )
}
pub(super) fn symbol_button(b: &NSButton, name: &str, description: &str) {
    if let Some(image) = symbol(name, description) {
        b.setTitle(&NSString::from_str(""));
        b.setImage(Some(&image));
        b.setImagePosition(NSCellImagePosition::ImageOnly);
    }
    b.setToolTip(Some(&NSString::from_str(description)));
}
pub(super) fn hide_menu_arrow(button: &NSPopUpButton) {
    if let Some(cell) = button
        .cell()
        .and_then(|cell| cell.downcast::<NSPopUpButtonCell>().ok())
    {
        cell.setArrowPosition(NSPopUpArrowPosition::NoArrow);
    }
}
pub(super) fn footer_style(button: &NSButton) {
    button.setControlSize(NSControlSize::Small);
    button.setBordered(false);
    button.setFont(Some(&NSFont::systemFontOfSize(
        NSFont::smallSystemFontSize(),
    )));
    button.setContentTintColor(Some(&NSColor::secondaryLabelColor()));
    button.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
}
pub(super) struct Panel {
    pub(super) popover: Retained<NSPopover>,
    pub(super) body: Retained<NSStackView>,
    pub(super) focus: Retained<super::popover_focus::Focus>,
}
impl Panel {
    pub(super) fn new(mtm: MainThreadMarker, width: f64) -> Self {
        let body = column(mtm, 10.);
        inset(&body, 16.);
        body.widthAnchor()
            .constraintEqualToConstant(width)
            .setActive(true);
        let controller = NSViewController::new(mtm);
        controller.setView(&body);
        let popover = NSPopover::new(mtm);
        popover.setContentViewController(Some(&controller));
        popover.setBehavior(NSPopoverBehavior::Transient);
        let focus = super::popover_focus::Focus::new(mtm);
        popover.setDelegate(Some(objc2::runtime::ProtocolObject::from_ref(&*focus)));
        Self {
            popover,
            body,
            focus,
        }
    }
    pub(super) fn resize(&self) {
        self.popover.setContentSize(self.body.fittingSize());
    }
    pub(super) fn dismiss_for_switch(&self) {
        self.popover.setAnimates(false);
        self.popover.close();
    }
    pub(super) fn show(&self, anchor: &NSButton, focus: &NSView) {
        if self.popover.isShown() {
            self.popover.close();
            return;
        }
        self.resize();
        self.popover
            .setAnimates(!NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion());
        self.popover.showRelativeToRect_ofView_preferredEdge(
            anchor.bounds(),
            anchor,
            NSRectEdge::MaxY,
        );
        if let Some(w) = focus.window() {
            w.makeKeyWindow();
            w.makeFirstResponder(Some(focus));
        }
    }
}
pub(super) struct Session {
    pub(super) model: Retained<NSButton>,
    pub(super) mode: Retained<NSPopUpButton>,
    pub(super) more: Retained<NSPopUpButton>,
    pub(super) panel: Panel,
    picker: Retained<NSPopUpButton>,
    model_row: Retained<NSStackView>,
    slider: Retained<NSSlider>,
    effort_row: Retained<NSStackView>,
    scale: Retained<NSStackView>,
    effort: Retained<NSTextField>,
    target: Rc<RefCell<Target>>,
    send: SendIntent,
    adapted: Cell<Option<(bool, bool, usize, usize)>>,
}
impl Session {
    pub(super) fn new(
        mtm: MainThreadMarker,
        target: Rc<RefCell<Target>>,
        send: SendIntent,
    ) -> Rc<Self> {
        let model = NSButton::new(mtm);
        identify(&model, "chat.model", "Model and effort");
        footer_style(&model);
        let mode = options::menu(mtm, "Mode", "chat.mode");
        footer_style(&mode);
        let more = options::menu(mtm, "More", "chat.more");
        footer_style(&more);
        hide_menu_arrow(&more);
        let panel = Panel::new(mtm, 320.);
        let model_row = row(mtm, 12.);
        let model_label = label(mtm, "Model");
        model_row.addArrangedSubview(&model_label);
        let picker =
            NSPopUpButton::initWithFrame_pullsDown(NSPopUpButton::alloc(mtm), NSRect::ZERO, false);
        identify(&picker, "chat.model.choice", "Model");
        model_row.addArrangedSubview(&picker);
        picker.setContentHuggingPriority_forOrientation(
            249.,
            NSLayoutConstraintOrientation::Horizontal,
        );
        super::fill_width(&panel.body, &model_row, 16.);
        let effort_row = row(mtm, 8.);
        effort_row.addArrangedSubview(&label(mtm, "Reasoning effort"));
        let spring = NSView::new(mtm);
        effort_row.addArrangedSubview(&spring);
        let effort = label(mtm, "");
        effort.setTextColor(Some(&NSColor::secondaryLabelColor()));
        effort_row.addArrangedSubview(&effort);
        super::fill_width(&panel.body, &effort_row, 16.);
        let slider = super::effort_slider::new(mtm);
        slider.setMinValue(0.);
        slider.setContinuous(false);
        slider.setAllowsTickMarkValuesOnly(true);
        identify(&slider, "chat.effort", "Reasoning effort");
        super::fill_width(&panel.body, &slider, 16.);
        let scale = row(mtm, 4.);
        scale.setDistribution(NSStackViewDistribution::EqualSpacing);
        super::fill_width(&panel.body, &scale, 16.);
        let this = Rc::new(Self {
            model,
            mode,
            more,
            panel,
            picker,
            model_row,
            slider,
            effort_row,
            scale,
            effort,
            target,
            send,
            adapted: Cell::default(),
        });
        let weak = Rc::downgrade(&this);
        bind(mtm, &this.model, move || {
            if let Some(s) = weak.upgrade() {
                let focus: &NSView = if s.model_row.isHidden() {
                    &s.slider
                } else {
                    &s.picker
                };
                s.panel.show(&s.model, focus);
            }
        });
        this
    }
    pub(super) fn configure(&self, cap: &SessionCapabilities) {
        let model = first(cap, Role::Model);
        let effort = first(cap, Role::Effort);
        let joined = [model.map(selected), effort.map(selected)]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" · ");
        self.model.setTitle(&NSString::from_str(&joined));
        self.model.setHidden(model.is_none() && effort.is_none());
        self.model.setToolTip(Some(&NSString::from_str(
            "Change model and reasoning effort",
        )));
        self.model
            .setAccessibilityLabel(Some(&NSString::from_str(&format!(
                "Model and reasoning effort, {joined}"
            ))));
        self.model_row.setHidden(model.is_none());
        self.picker.removeAllItems();
        if let Some(o) = model {
            for c in &o.choices {
                self.picker.addItemWithTitle(&NSString::from_str(&c.label));
            }
            self.picker.selectItemAtIndex(
                o.choices
                    .iter()
                    .position(|c| c.id == o.value)
                    .map_or(-1, |i| i as isize),
            );
            self.bind_selection(&self.picker, o, false);
        }
        for view in [&*self.slider as &NSView, &*self.effort_row, &*self.scale] {
            view.setHidden(effort.is_none());
        }
        if let Some(o) = effort {
            let current = o.choices.iter().position(|c| c.id == o.value);
            self.slider.setMaxValue((o.choices.len() - 1).max(1) as f64);
            self.slider.setNumberOfTickMarks(o.choices.len() as isize);
            self.slider.setDoubleValue(current.unwrap_or(0) as f64);
            self.effort.setStringValue(&NSString::from_str(selected(o)));
            self.slider
                .setAccessibilityValueDescription(Some(&NSString::from_str(selected(o))));
            for v in self.scale.arrangedSubviews() {
                self.scale.removeArrangedSubview(&v);
                v.removeFromSuperview();
            }
            for c in &o.choices {
                let t = label(self.model.mtm(), &c.label);
                t.setFont(Some(&NSFont::systemFontOfSize(
                    NSFont::smallSystemFontSize(),
                )));
                t.setTextColor(Some(&NSColor::secondaryLabelColor()));
                t.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
                self.scale.addArrangedSubview(&t);
            }
            self.bind_selection(&self.slider, o, true);
        }
        self.mode_menu(cap);
        self.overflow(cap);
        if self.model.isHidden() {
            self.panel.dismiss_for_switch();
        } else if self.panel.popover.isShown() {
            self.panel.resize();
        }
    }
    fn bind_selection(&self, control: &NSControl, option: &SessionOption, is_slider: bool) {
        let (target, send) = (self.target.clone(), self.send.clone());
        let chat = target.borrow().chat.clone();
        let original = option.clone();
        let slider = Weak::from_retained(&self.slider);
        let picker = Weak::from_retained(&self.picker);
        bind(control.mtm(), control, move || {
            let Some(slider) = slider.load() else {
                return;
            };
            let Some(picker) = picker.load() else {
                return;
            };
            let selected = if is_slider {
                slider.doubleValue().round() as isize
            } else {
                picker.indexOfSelectedItem()
            };
            let prior = original.choices.iter().position(|c| c.id == original.value);
            if is_slider {
                slider.setDoubleValue(prior.unwrap_or(0) as f64);
            } else {
                picker.selectItemAtIndex(prior.map_or(-1, |n| n as isize));
            }
            let Some(choice) = usize::try_from(selected)
                .ok()
                .and_then(|i| original.choices.get(i))
            else {
                return;
            };
            let mut current = target.borrow_mut();
            if current.chat != chat
                || choice.id == original.value
                || !current.capabilities.options.contains(&original)
            {
                return;
            }
            let intent = current.command(Action::Control {
                control: ControlAction::SetOption {
                    id: original.id.clone(),
                    value: choice.id.clone(),
                },
            });
            drop(current);
            if let Some(i) = intent {
                send(i);
            }
        });
    }
    fn mode_menu(&self, cap: &SessionCapabilities) {
        let mut opts: Vec<_> = cap
            .options
            .iter()
            .filter(|o| matches!(role(o), Role::Mode | Role::Permissions) && !o.choices.is_empty())
            .collect();
        opts.sort_by_key(|o| {
            if role(o) == Role::Mode {
                0
            } else if o.id == "permissions" {
                1
            } else {
                2
            }
        });
        let text = opts.first().map_or("Mode", |o| selected(o));
        let menu = options::begin(self.mode.mtm(), &self.mode, text);
        self.mode.setHidden(opts.is_empty());
        self.mode
            .setAccessibilityLabel(Some(&NSString::from_str(&format!("Mode, {text}"))));
        let grouped = opts.len() > 1;
        for o in opts {
            self.choices(&menu, o, grouped);
        }
    }
    fn choices(&self, menu: &NSMenu, o: &SessionOption, grouped: bool) {
        let group = grouped.then(|| options::submenu(menu.mtm(), menu, &o.label));
        let m = group.as_deref().unwrap_or(menu);
        for c in &o.choices {
            let item = menu_action(
                m.mtm(),
                m,
                &c.label,
                options::command(
                    &self.target,
                    &self.send,
                    Action::Control {
                        control: ControlAction::SetOption {
                            id: o.id.clone(),
                            value: c.id.clone(),
                        },
                    },
                ),
            );
            item.setState(isize::from(c.id == o.value));
        }
    }
    fn overflow(&self, cap: &SessionCapabilities) {
        self.adapted.set(None);
        let m = options::begin(self.more.mtm(), &self.more, "More");
        if let Some(first) = m.itemAtIndex(0) {
            first.setImage(symbol("ellipsis.circle", "More session settings").as_deref());
            first.setTitle(&NSString::from_str(""));
        }
        for o in cap.options.iter().filter(|o| !promoted(cap, o)) {
            self.choices(&m, o, true);
        }
        if cap.compact {
            menu_action(
                m.mtm(),
                &m,
                "Compact Context",
                options::command(
                    &self.target,
                    &self.send,
                    Action::Control {
                        control: ControlAction::Compact,
                    },
                ),
            );
        }
        self.more.setHidden(m.numberOfItems() < 2);
    }
    pub(super) fn enable(&self, ready: bool) {
        self.model.setEnabled(ready);
        self.mode.setEnabled(ready);
        self.more.setEnabled(ready);
        self.picker.setEnabled(ready);
        self.slider
            .setEnabled(ready && self.slider.numberOfTickMarks() > 1);
    }
    pub(super) fn steer_enabled(&self, enabled: bool) {
        if let Some(item) = self.more.menu().and_then(|m| m.itemWithTag(602)) {
            item.setEnabled(enabled);
        }
    }
    pub(super) fn adapt(
        &self,
        narrow: bool,
        queue: &Retained<NSPopUpButton>,
        steer: &Retained<NSButton>,
        can_steer: bool,
        steer_action: &Rc<dyn Fn()>,
    ) {
        const QUEUE_TAG: isize = 601;
        const STEER_TAG: isize = 602;
        let Some(menu) = self.more.menu() else {
            return;
        };
        let queued = queue.menu().filter(|m| m.numberOfItems() > 1);
        queue.setHidden(narrow || queued.is_none());
        steer.setHidden(narrow || !can_steer);
        self.steer_enabled(steer.isEnabled());
        let key = Some((
            narrow,
            can_steer,
            Retained::as_ptr(&menu) as usize,
            queued.as_ref().map_or(0, |m| Retained::as_ptr(m) as usize),
        ));
        if self.adapted.replace(key) == key {
            return;
        }
        if let Some(old) = menu.itemWithTag(QUEUE_TAG) {
            menu.removeItem(&old);
        }
        if narrow && let Some(original) = queued {
            let copy = original.copy();
            let title = copy
                .itemAtIndex(0)
                .map(|i| i.title())
                .unwrap_or_else(|| NSString::from_str("Queued messages"));
            copy.removeItemAtIndex(0);
            let item = NSMenuItem::new(self.more.mtm());
            item.setTag(QUEUE_TAG);
            item.setTitle(&title);
            item.setSubmenu(Some(&copy));
            menu.addItem(&item);
        }
        if narrow && can_steer {
            let item = menu.itemWithTag(STEER_TAG).unwrap_or_else(|| {
                let action = steer_action.clone();
                let item = menu_action(self.more.mtm(), &menu, "Steer current turn", move || {
                    action()
                });
                item.setTag(STEER_TAG);
                item
            });
            item.setEnabled(steer.isEnabled());
        } else if let Some(old) = menu.itemWithTag(STEER_TAG) {
            menu.removeItem(&old);
        }
        self.more.setHidden(menu.numberOfItems() < 2);
    }
}
