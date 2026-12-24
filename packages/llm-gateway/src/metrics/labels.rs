//! Bounds on label values taken from requests.

use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};

const MAX_DISTINCT_VALUES: usize = 256;
const MAX_VALUE_CHARS: usize = 128;
const OVERFLOW_VALUE: &str = "other";

/// Passes through a fixed number of distinct label values and reports the rest as `other`, so a
/// client cannot create metric series without limit by inventing names.
#[derive(Debug, Default)]
pub(super) struct LabelLimiter {
    seen: Mutex<HashSet<String>>,
}

impl LabelLimiter {
    /// `admit` is whether an unseen value may take one of the slots.
    pub(super) fn bound(&self, raw: &str, admit: bool) -> String {
        let value: String = non_empty_label(raw).chars().take(MAX_VALUE_CHARS).collect();
        let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        if seen.contains(&value) {
            return value;
        }
        if !admit || seen.len() >= MAX_DISTINCT_VALUES {
            return OVERFLOW_VALUE.to_owned();
        }
        seen.insert(value.clone());
        value
    }
}

pub(super) fn non_empty_label(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "unknown".to_owned()
    } else {
        trimmed.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_distinct_values_and_keeps_known_ones() {
        let labels = LabelLimiter::default();
        assert_eq!(labels.bound("typo", false), "other");
        for n in 0..MAX_DISTINCT_VALUES {
            assert_eq!(labels.bound(&format!("m{n}"), true), format!("m{n}"));
        }
        assert_eq!(labels.bound("one-more", true), "other");
        assert_eq!(labels.bound("m3", false), "m3");
        assert_eq!(labels.bound(" ", true), "other");
    }
}
