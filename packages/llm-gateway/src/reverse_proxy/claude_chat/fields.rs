//! Reads a JSON request so that nothing in it can be overlooked.

use crate::types::GatewayError;
use serde_json::{Map, Value};

pub(super) type Result<T> = std::result::Result<T, GatewayError>;

pub(super) fn bad(message: impl std::fmt::Display) -> GatewayError {
    GatewayError::BadRequest(format!("cannot send this request to Claude: {message}"))
}

/// The fields of one JSON object. Whatever is not taken is refused, never dropped.
pub(super) struct Fields {
    map: Map<String, Value>,
    pub(super) at: String,
}

impl Fields {
    pub(super) fn new(value: Value, at: impl Into<String>) -> Result<Self> {
        let at = at.into();
        match value {
            Value::Object(map) => Ok(Self { map, at }),
            _ => Err(bad(format!("{at} must be an object"))),
        }
    }

    pub(super) fn take(&mut self, name: &str) -> Option<Value> {
        self.map.remove(name).filter(|value| !value.is_null())
    }

    pub(super) fn require(&mut self, name: &str) -> Result<Value> {
        self.take(name)
            .ok_or_else(|| bad(format!("{} needs '{name}'", self.at)))
    }

    pub(super) fn text(&mut self, name: &str) -> Result<String> {
        match self.require(name)? {
            Value::String(text) => Ok(text),
            _ => Err(bad(format!("{} '{name}' must be a string", self.at))),
        }
    }

    pub(super) fn list(&mut self, name: &str) -> Result<Vec<Value>> {
        match self.take(name) {
            None => Ok(Vec::new()),
            Some(Value::Array(items)) => Ok(items),
            Some(_) => Err(bad(format!("{} '{name}' must be an array", self.at))),
        }
    }

    pub(super) fn flag(&mut self, name: &str) -> Result<Option<bool>> {
        match self.take(name) {
            None => Ok(None),
            Some(Value::Bool(flag)) => Ok(Some(flag)),
            Some(_) => Err(bad(format!("{} '{name}' must be a boolean", self.at))),
        }
    }

    /// Accept a field only when it says what happens anyway.
    pub(super) fn only(&mut self, name: &str, no_effect: &[Value]) -> Result<()> {
        match self.take(name) {
            Some(value) if !no_effect.contains(&value) => {
                Err(bad(format!("{} '{name}' is not supported", self.at)))
            }
            _ => Ok(()),
        }
    }

    pub(super) fn finish(self) -> Result<()> {
        match self.map.iter().find(|(_, value)| !value.is_null()) {
            Some((name, _)) => Err(bad(format!("{} '{name}' is not supported", self.at))),
            None => Ok(()),
        }
    }
}

pub(super) fn require_function_type(from: &mut Fields) -> Result<()> {
    let kind = from.text("type")?;
    if kind == "function" {
        Ok(())
    } else {
        Err(bad(format!("{} type '{kind}' is not supported", from.at)))
    }
}

pub(super) fn keep_cache_control(from: &mut Fields, to: &mut Map<String, Value>) {
    if let Some(cache_control) = from.take("cache_control") {
        to.insert("cache_control".into(), cache_control);
    }
}
