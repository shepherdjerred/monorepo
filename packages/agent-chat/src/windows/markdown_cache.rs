use super::Content;
use std::collections::HashMap;

/// Only the selected conversation owns these rows. Sequence identifies the
/// message and revision identifies its most recent streamed delta.
#[derive(Default)]
pub(super) struct AssistantRows {
    rows: HashMap<u64, (Option<u64>, Content)>,
    #[cfg(test)]
    parses: usize,
}

impl AssistantRows {
    pub(super) fn get(&mut self, sequence: u64, revision: u64, text: &str) -> &Content {
        let (previous, rendered) = self.rows.entry(sequence).or_default();
        if *previous != Some(revision) {
            *rendered = Content::default();
            rendered.markdown(text);
            *previous = Some(revision);
            #[cfg(test)]
            {
                self.parses += 1;
            }
        }
        rendered
    }
}

impl Content {
    pub(super) fn append(&mut self, row: &Self) {
        let offset = self.len;
        self.text.push_str(&row.text);
        self.spans.extend(
            row.spans
                .iter()
                .map(|&(start, end, style)| (offset + start, offset + end, style)),
        );
        self.links.extend(row.links.iter().cloned().map(|mut link| {
            link.range = offset + link.range.start..offset + link.range.end;
            link
        }));
        self.len += row.len;
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Transcript, Window, id};
    use agent_chat_protocol::{ChatEvent, ChatState};
    use windows_sys::Win32::UI::WindowsAndMessaging::{ES_MULTILINE, ES_READONLY};

    #[test]
    fn streaming_reuses_prior_markdown_and_switching_chats_clears_the_richedit()
    -> Result<(), String> {
        let mut window = Window::new()?;
        window.create(
            id::TRANSCRIPT,
            "RICHEDIT50W",
            "",
            (ES_MULTILINE | ES_READONLY) as u32,
            false,
        )?;
        let mut transcript = Transcript::default();
        let mut state = ChatState::default();
        let mut render = |text: &str, user: bool| -> Result<(), String> {
            let event = if user {
                ChatEvent::UserMessage { text: text.into() }
            } else {
                ChatEvent::AssistantDelta { text: text.into() }
            };
            state.apply(&event).map_err(|e| e.to_string())?;
            transcript.present(&window, &state, "Agent");
            Ok(())
        };
        render(
            "private to the first host 🪴 [docs](https://example.org)",
            false,
        )?;
        render("next turn", true)?;
        render("stream", false)?;
        render("ing", false)?;
        assert_eq!(
            transcript.markdown.parses, 3,
            "only the streaming row should be reparsed"
        );
        assert_eq!(transcript.markdown.rows.len(), 2);
        assert!(window.text(id::TRANSCRIPT).contains("streaming"));
        let label = transcript.text.find("docs").ok_or("link label missing")?;
        let link_offset = transcript.text[..label].encode_utf16().count();
        assert!(crate::windows::links::at(link_offset).is_some());
        // The host and selected-chat transitions call this same boundary.
        transcript.clear(&window);
        assert!(window.text(id::TRANSCRIPT).is_empty());
        assert!(transcript.markdown.rows.is_empty());
        assert!(crate::windows::links::at(link_offset).is_none());
        let mut other = ChatState::default();
        other
            .apply(&ChatEvent::AssistantDelta {
                text: "different host".into(),
            })
            .map_err(|e| e.to_string())?;
        while other.sequence < state.sequence {
            other
                .apply(&ChatEvent::Context {
                    used: 1,
                    capacity: None,
                })
                .map_err(|e| e.to_string())?;
        }
        transcript.present(&window, &other, "Agent");
        let text = window.text(id::TRANSCRIPT);
        assert!(text.contains("different host"));
        assert!(!text.contains("private") && !text.contains("stream"));
        assert_eq!(transcript.markdown.parses, 1);
        Ok(())
    }
}
