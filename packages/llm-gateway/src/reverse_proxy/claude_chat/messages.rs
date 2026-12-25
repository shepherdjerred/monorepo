use super::fields::{Fields, Result, bad, keep_cache_control, require_function_type};
use serde_json::{Map, Value, json};

#[derive(Default)]
pub(super) struct Messages {
    pub(super) system: Vec<Value>,
    pub(super) turns: Vec<Value>,
    pub(super) has_history: bool,
}

pub(super) fn messages(from: Vec<Value>) -> Result<Messages> {
    let mut to = Messages::default();
    let mut results: Vec<Value> = Vec::new();
    for message in from {
        let mut message = Fields::new(message, "a message")?;
        let role = message.text("role")?;
        if role == "tool" {
            // Claude takes every result for one assistant turn in one user message.
            results.push(tool_result(message)?);
            continue;
        }
        flush_tool_results(&mut to.turns, &mut results);
        match role.as_str() {
            "system" | "developer" => {
                let blocks = text_blocks(message.require("content")?)?;
                if to.turns.is_empty() {
                    to.system.extend(blocks);
                } else {
                    // Moving a later instruction to the start would change what it applies to.
                    to.turns.push(turn("system", blocks)?);
                }
            }
            "user" => {
                let content = user_content(message.require("content")?)?;
                to.turns.push(turn("user", content)?);
            }
            "assistant" => {
                to.has_history = true;
                // Claude can answer with nothing, and clients send that back. Claude refuses it,
                // and joins the user messages around it when it is gone.
                // <https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons>
                let content = assistant_content(&mut message)?;
                if !content.is_empty() {
                    to.turns.push(turn("assistant", content)?);
                }
            }
            _ => return Err(bad(format!("message role '{role}' is not supported"))),
        }
        message.finish()?;
    }
    flush_tool_results(&mut to.turns, &mut results);
    Ok(to)
}

/// Claude refuses a turn without content, and leaving one out would change the conversation.
fn turn(role: &str, content: Vec<Value>) -> Result<Value> {
    if content.is_empty() {
        return Err(bad(format!("a message with role '{role}' is empty")));
    }
    Ok(json!({"role": role, "content": content}))
}

fn flush_tool_results(turns: &mut Vec<Value>, results: &mut Vec<Value>) {
    if !results.is_empty() {
        turns.push(json!({"role": "user", "content": std::mem::take(results)}));
    }
}

fn tool_result(mut message: Fields) -> Result<Value> {
    let id = message.text("tool_call_id")?;
    let content = text_blocks(message.require("content")?)?;
    message.finish()?;
    Ok(json!({"type": "tool_result", "tool_use_id": id, "content": content}))
}

/// Claude refuses a text block without text, and clients send them.
fn is_empty_text(part: &Value) -> bool {
    ["text", "refusal"]
        .iter()
        .any(|kind| part["type"] == *kind && part[kind] == "")
}

fn parts(content: Value) -> Result<Vec<Fields>> {
    match content {
        Value::String(text) if text.is_empty() => Ok(Vec::new()),
        Value::String(text) => Ok(vec![Fields::new(
            json!({"type": "text", "text": text}),
            "content",
        )?]),
        Value::Array(parts) => parts
            .into_iter()
            .filter(|part| !is_empty_text(part))
            .map(|part| Fields::new(part, "a content part"))
            .collect(),
        _ => Err(bad("message content must be a string or an array")),
    }
}

fn text_blocks(content: Value) -> Result<Vec<Value>> {
    parts(content)?
        .into_iter()
        .map(|mut part| match part.text("type")?.as_str() {
            "text" => text_block(part, "text"),
            other => Err(bad(format!("'{other}' content is not supported here"))),
        })
        .collect()
}

fn text_block(mut part: Fields, field: &str) -> Result<Value> {
    let mut block = Map::new();
    block.insert("type".into(), json!("text"));
    block.insert("text".into(), json!(part.text(field)?));
    keep_cache_control(&mut part, &mut block);
    part.finish()?;
    Ok(Value::Object(block))
}

fn user_content(content: Value) -> Result<Vec<Value>> {
    parts(content)?
        .into_iter()
        .map(|mut part| match part.text("type")?.as_str() {
            "text" => text_block(part, "text"),
            "image_url" => image_block(part),
            other => Err(bad(format!("'{other}' content is not supported"))),
        })
        .collect()
}

fn image_block(mut part: Fields) -> Result<Value> {
    let mut image = Fields::new(part.require("image_url")?, "'image_url'")?;
    let url = image.text("url")?;
    image.only("detail", &[json!("auto")])?;
    image.finish()?;
    let source = if let Some(data) = url.strip_prefix("data:") {
        let (media_type, data) = data
            .split_once(";base64,")
            .ok_or_else(|| bad("an image data URL must be base64"))?;
        json!({"type": "base64", "media_type": media_type, "data": data})
    } else {
        json!({"type": "url", "url": url})
    };
    let mut block = Map::new();
    block.insert("type".into(), json!("image"));
    block.insert("source".into(), source);
    keep_cache_control(&mut part, &mut block);
    part.finish()?;
    Ok(Value::Object(block))
}

fn assistant_content(message: &mut Fields) -> Result<Vec<Value>> {
    let mut blocks = Vec::new();
    if let Some(content) = message.take("content") {
        for mut part in parts(content)? {
            blocks.push(match part.text("type")?.as_str() {
                "text" => text_block(part, "text")?,
                "refusal" => text_block(part, "refusal")?,
                other => return Err(bad(format!("'{other}' content is not supported here"))),
            });
        }
    }
    // OpenAI's own answers carry `null`, which counts as absent.
    match message.take("refusal") {
        None => {}
        // Claude refuses an empty text block.
        Some(Value::String(refusal)) if refusal.is_empty() => {}
        Some(Value::String(refusal)) => blocks.push(json!({"type": "text", "text": refusal})),
        Some(_) => return Err(bad("a message's 'refusal' must be a string")),
    }
    // OpenAI's own answers carry this, and clients send them back whole.
    message.only("annotations", &[json!([])])?;
    for call in message.list("tool_calls")? {
        blocks.push(tool_use(call)?);
    }
    Ok(blocks)
}

fn tool_use(call: Value) -> Result<Value> {
    let mut call = Fields::new(call, "a tool call")?;
    require_function_type(&mut call)?;
    let id = call.text("id")?;
    let mut function = Fields::new(call.require("function")?, "a tool call's function")?;
    let name = function.text("name")?;
    let arguments = function.text("arguments")?;
    function.finish()?;
    call.finish()?;
    let input = if arguments.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str::<Value>(&arguments)
            .ok()
            .filter(Value::is_object)
            .ok_or_else(|| {
                bad(format!(
                    "the arguments of tool call '{id}' are not an object"
                ))
            })?
    };
    Ok(json!({"type": "tool_use", "id": id, "name": name, "input": input}))
}
