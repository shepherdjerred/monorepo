//! Complete the token at the native insertion point. AppKit uses UTF-16 offsets.
use super::super::controls::menu_action;
use super::{SendIntent, Target, options};
use agent_chat_client::Intent;
use agent_chat_protocol::{ChatId, PromptPart};
use objc2::{
    MainThreadMarker, MainThreadOnly,
    rc::{Retained, Weak},
};
use objc2_app_kit::{NSPopUpButton, NSTextInputClient, NSTextView};
use objc2_foundation::{NSRange, NSString};
use std::{cell::RefCell, rc::Rc};

fn token(editor: &NSTextView) -> Option<(char, String, NSRange)> {
    if editor.hasMarkedText() {
        return None;
    }
    let selected = editor.selectedRange();
    if selected.length != 0 {
        return None;
    }
    let source = editor.string();
    if selected.location > source.length() {
        return None;
    }
    let prefix = source.substringToIndex(selected.location).to_string();
    let word = prefix.split(char::is_whitespace).next_back()?;
    let kind = word.chars().next()?;
    if !matches!(kind, '@' | '/') {
        return None;
    }
    let len = word.encode_utf16().count();
    Some((
        kind,
        word[1..].to_owned(),
        NSRange::new(selected.location - len, len),
    ))
}

pub(super) struct Suggestions {
    pub(super) menu: Retained<NSPopUpButton>,
    editor: Weak<NSTextView>,
    target: Rc<RefCell<Target>>,
    send: SendIntent,
    requested: RefCell<Option<(ChatId, String)>>,
    offered: RefCell<Vec<String>>,
    matches: RefCell<(String, Vec<String>)>,
    signature: RefCell<Option<(char, String, Vec<String>)>>,
}
impl Suggestions {
    pub(super) fn new(
        mtm: MainThreadMarker,
        editor: &Retained<NSTextView>,
        target: Rc<RefCell<Target>>,
        send: SendIntent,
    ) -> Rc<Self> {
        let menu = options::menu(mtm, "Suggestions", "chat.suggestions");
        menu.setHidden(true);
        Rc::new(Self {
            menu,
            editor: Weak::from_retained(editor),
            target,
            send,
            requested: Default::default(),
            offered: Default::default(),
            matches: Default::default(),
            signature: Default::default(),
        })
    }
    pub(super) fn received(self: &Rc<Self>, query: &str, paths: &[String], reset: bool) {
        if reset {
            self.requested.replace(None);
        }
        if reset || self.matches.borrow().0 != query || self.matches.borrow().1 != paths {
            self.matches.replace((query.to_owned(), paths.to_vec()));
            self.changed();
        }
    }
    pub(super) fn changed(self: &Rc<Self>) {
        let Some(editor) = self.editor.load() else {
            return;
        };
        let Some((kind, query, _)) = token(&editor) else {
            self.menu.setHidden(true);
            self.signature.take();
            self.offered.borrow_mut().clear();
            return;
        };
        let options = if kind == '/' {
            self.target
                .borrow()
                .capabilities
                .commands
                .iter()
                .filter(|c| c.trim_start_matches('/').starts_with(&query))
                .take(15)
                .cloned()
                .collect::<Vec<_>>()
        } else {
            let Some(chat) = self.target.borrow().chat.clone() else {
                return;
            };
            let id = (chat, query.clone());
            if self.requested.borrow().as_ref() != Some(&id) {
                self.requested.replace(Some(id.clone()));
                (self.send)(Intent::Files(id.0, id.1));
            }
            let matches = self.matches.borrow();
            if matches.0 == query {
                matches.1.clone()
            } else {
                vec![]
            }
        };
        if self
            .signature
            .borrow()
            .as_ref()
            .is_some_and(|s| s.0 == kind && s.1 == query && s.2 == options)
        {
            return;
        }
        self.signature.replace(Some((kind, query, options.clone())));
        self.offered.replace(options.clone());
        self.menu.setHidden(options.is_empty());
        let mtm = self.menu.mtm();
        let menu = options::begin(
            mtm,
            &self.menu,
            if kind == '/' {
                "Commands"
            } else {
                "Workspace Files"
            },
        );
        for choice in options {
            let weak = Rc::downgrade(self);
            menu_action(mtm, &menu, &choice.clone(), move || {
                if let Some(s) = weak.upgrade() {
                    s.choose(&choice);
                }
            });
        }
    }
    pub(super) fn complete(&self) -> bool {
        let first = self.offered.borrow().first().cloned();
        first.is_some_and(|v| self.choose(&v))
    }
    fn choose(&self, value: &str) -> bool {
        let Some(editor) = self.editor.load() else {
            return false;
        };
        let Some((kind, query, range)) = token(&editor) else {
            return false;
        };
        if !self
            .signature
            .borrow()
            .as_ref()
            .is_some_and(|s| s.0 == kind && s.1 == query && s.2.iter().any(|v| v == value))
        {
            return false;
        }
        let directory = kind == '@' && value.ends_with('/');
        let replacement = if kind == '/' {
            format!("/{} ", value.trim_start_matches('/'))
        } else if directory {
            format!("@{value}")
        } else {
            String::new()
        };
        let content = NSString::from_str(&replacement);
        if editor.shouldChangeTextInRange_replacementString(range, Some(&content)) {
            if kind == '@' && !directory {
                let mut target = self.target.borrow_mut();
                let part = PromptPart::Resource { path: value.into() };
                if !target.parts.contains(&part) {
                    target.parts.push(part);
                }
            }
            editor.replaceCharactersInRange_withString(range, &content);
            editor.setSelectedRange(NSRange::new(
                range.location + replacement.encode_utf16().count(),
                0,
            ));
            editor.didChangeText();
            if let Some(w) = editor.window() {
                w.makeFirstResponder(Some(&editor));
            }
            true
        } else {
            false
        }
    }
}
