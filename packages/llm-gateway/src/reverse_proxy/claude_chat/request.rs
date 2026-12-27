use super::fields::{Fields, Result, bad, keep_cache_control, require_function_type};
use super::messages::messages;
use serde_json::{Map, Value, json};

/// What to allow when the caller sets no limit, which OpenAI permits and Anthropic does not.
/// Every current Claude model accepts it.
const DEFAULT_MAX_TOKENS: u64 = 64_000;

#[derive(Debug, Clone)]
pub(in crate::reverse_proxy) struct ClaudeRequest {
    pub(in crate::reverse_proxy) body: Value,
    /// The caller asked for a final chunk with usage.
    pub(in crate::reverse_proxy) include_usage: bool,
}

/// Translate a chat completions request to run `model`.
pub(in crate::reverse_proxy) fn translate_request(
    request: Value,
    model: Option<&str>,
) -> Result<ClaudeRequest> {
    let mut from = Fields::new(request, "the request")?;
    let mut body = Map::new();
    let named = from.text("model")?;
    body.insert("model".into(), json!(model.unwrap_or(&named)));
    body.insert("max_tokens".into(), max_tokens(&mut from)?);
    let messages = messages(from.list("messages")?)?;
    if !messages.system.is_empty() {
        body.insert("system".into(), Value::Array(messages.system));
    }
    body.insert("messages".into(), Value::Array(messages.turns));

    copy_generation_settings(&mut from, &mut body)?;
    tools(&mut from, &mut body)?;
    output_config(&mut from, &mut body)?;
    service_tier(&mut from, &mut body)?;
    end_user(&mut from, &mut body)?;
    refuse_what_has_no_equivalent(&mut from)?;

    let include_usage = stream_options(&mut from)?;
    let cache_control = from.take("cache_control").or_else(|| {
        // A conversation that has started to grow repays the cost of writing its prefix.
        (messages.has_history && !has_cache_mark(&body)).then(|| json!({"type": "ephemeral"}))
    });
    if let Some(cache_control) = cache_control {
        body.insert("cache_control".into(), cache_control);
    }
    from.finish()?;
    Ok(ClaudeRequest {
        body: Value::Object(body),
        include_usage,
    })
}

/// Whether the caller marked a block or a tool. A tool may have a field with the same name, which
/// is not a mark.
fn has_cache_mark(body: &Map<String, Value>) -> bool {
    fn marked(item: &Value) -> bool {
        item.get("cache_control").is_some()
            || item["content"]
                .as_array()
                .is_some_and(|blocks| blocks.iter().any(marked))
    }
    ["system", "messages", "tools"]
        .iter()
        .filter_map(|name| body.get(*name)?.as_array())
        .flatten()
        .any(marked)
}

fn max_tokens(from: &mut Fields) -> Result<Value> {
    match (from.take("max_completion_tokens"), from.take("max_tokens")) {
        (Some(new), Some(old)) if new != old => {
            Err(bad("'max_tokens' and 'max_completion_tokens' differ"))
        }
        (Some(limit), _) | (None, Some(limit)) => Ok(limit),
        (None, None) => Ok(json!(DEFAULT_MAX_TOKENS)),
    }
}

fn copy_generation_settings(from: &mut Fields, body: &mut Map<String, Value>) -> Result<()> {
    if let Some(temperature) = from.take("temperature") {
        if temperature
            .as_f64()
            .is_none_or(|value| !(0.0..=1.0).contains(&value))
        {
            return Err(bad("Claude's 'temperature' goes from 0 to 1"));
        }
        body.insert("temperature".into(), temperature);
    }
    if let Some(top_p) = from.take("top_p") {
        body.insert("top_p".into(), top_p);
    }
    if let Some(stream) = from.flag("stream")? {
        body.insert("stream".into(), json!(stream));
    }
    match from.take("stop") {
        None => {}
        Some(stop @ Value::String(_)) => {
            body.insert("stop_sequences".into(), json!([stop]));
        }
        Some(stops @ Value::Array(_)) => {
            body.insert("stop_sequences".into(), stops);
        }
        Some(_) => return Err(bad("'stop' must be a string or an array")),
    }
    Ok(())
}

fn stream_options(from: &mut Fields) -> Result<bool> {
    let Some(options) = from.take("stream_options") else {
        return Ok(false);
    };
    let mut options = Fields::new(options, "'stream_options'")?;
    let include_usage = options.flag("include_usage")?.unwrap_or(false);
    options.only("include_obfuscation", &[json!(false)])?;
    options.finish()?;
    Ok(include_usage)
}

fn service_tier(from: &mut Fields, body: &mut Map<String, Value>) -> Result<()> {
    let tier = match from.take("service_tier") {
        None => return Ok(()),
        Some(tier) if tier == "auto" => "auto",
        Some(tier) if tier == "default" => "standard_only",
        Some(tier) => return Err(bad(format!("'service_tier' {tier} is not supported"))),
    };
    body.insert("service_tier".into(), json!(tier));
    Ok(())
}

fn end_user(from: &mut Fields, body: &mut Map<String, Value>) -> Result<()> {
    let id = match (from.take("safety_identifier"), from.take("user")) {
        (Some(new), Some(old)) if new != old => {
            return Err(bad("'user' and 'safety_identifier' differ"));
        }
        (Some(id), _) | (None, Some(id)) => id,
        (None, None) => return Ok(()),
    };
    body.insert("metadata".into(), json!({"user_id": id}));
    Ok(())
}

fn refuse_what_has_no_equivalent(from: &mut Fields) -> Result<()> {
    from.only("n", &[json!(1)])?;
    from.only("logprobs", &[json!(false)])?;
    from.only("store", &[json!(false)])?;
    from.only("metadata", &[json!({})])?;
    from.only("logit_bias", &[json!({})])?;
    from.only("modalities", &[json!(["text"])])?;
    for penalty in ["presence_penalty", "frequency_penalty"] {
        from.only(penalty, &[json!(0), json!(0.0)])?;
    }
    Ok(())
}

fn output_config(from: &mut Fields, body: &mut Map<String, Value>) -> Result<()> {
    let mut config = Map::new();
    if let Some(effort) = from.take("reasoning_effort") {
        match effort.as_str() {
            Some("none") => {
                body.insert("thinking".into(), json!({"type": "disabled"}));
            }
            Some("low" | "medium" | "high" | "xhigh" | "max") => {
                config.insert("effort".into(), effort);
            }
            _ => {
                return Err(bad(format!("'reasoning_effort' {effort} is not supported")));
            }
        }
    }
    if let Some(format) = from.take("response_format") {
        let mut format = Fields::new(format, "'response_format'")?;
        match format.text("type")?.as_str() {
            "text" => {}
            "json_schema" => {
                let schema = json_schema(format.require("json_schema")?)?;
                config.insert(
                    "format".into(),
                    json!({"type": "json_schema", "schema": schema}),
                );
            }
            other => {
                return Err(bad(format!(
                    "'response_format' '{other}' is not supported; use 'json_schema'"
                )));
            }
        }
        format.finish()?;
    }
    if !config.is_empty() {
        body.insert("output_config".into(), Value::Object(config));
    }
    Ok(())
}

/// Claude always enforces the schema, which satisfies `strict` whether or not it is set. The name
/// is only a label.
fn json_schema(value: Value) -> Result<Value> {
    let mut from = Fields::new(value, "'json_schema'")?;
    from.take("name");
    from.flag("strict")?;
    let mut schema = from.require("schema")?;
    if let Some(description) = from.take("description")
        && let Some(schema) = schema.as_object_mut()
    {
        schema.entry("description").or_insert(description);
    }
    from.finish()?;
    Ok(schema)
}

fn tools(from: &mut Fields, body: &mut Map<String, Value>) -> Result<()> {
    let tools = from
        .list("tools")?
        .into_iter()
        .map(tool)
        .collect::<Result<Vec<_>>>()?;
    let parallel = from.flag("parallel_tool_calls")?;
    let choice = from.take("tool_choice");
    if tools.is_empty() {
        let unused = choice.is_none_or(|choice| choice == "none" || choice == "auto");
        return if unused && parallel.is_none() {
            Ok(())
        } else {
            Err(bad("'tool_choice' and 'parallel_tool_calls' need 'tools'"))
        };
    }
    body.insert("tools".into(), Value::Array(tools));
    let mut choice = match choice {
        None if parallel == Some(false) => json!({"type": "auto"}),
        None => return Ok(()),
        Some(Value::String(mode)) => match mode.as_str() {
            "none" => json!({"type": "none"}),
            "auto" => json!({"type": "auto"}),
            "required" => json!({"type": "any"}),
            _ => return Err(bad(format!("'tool_choice' '{mode}' is not supported"))),
        },
        Some(choice) => json!({"type": "tool", "name": function_name(choice)?}),
    };
    if parallel == Some(false) && choice["type"] != "none" {
        choice["disable_parallel_tool_use"] = json!(true);
    }
    body.insert("tool_choice".into(), choice);
    Ok(())
}

fn function_name(choice: Value) -> Result<String> {
    let mut choice = Fields::new(choice, "'tool_choice'")?;
    require_function_type(&mut choice)?;
    let mut function = Fields::new(choice.require("function")?, "'tool_choice'")?;
    let name = function.text("name")?;
    function.finish()?;
    choice.finish()?;
    Ok(name)
}

fn tool(value: Value) -> Result<Value> {
    let mut from = Fields::new(value, "a tool")?;
    require_function_type(&mut from)?;
    let mut function = Fields::new(from.require("function")?, "a tool's function")?;
    let mut tool = Map::new();
    tool.insert("name".into(), json!(function.text("name")?));
    if let Some(description) = function.take("description") {
        tool.insert("description".into(), description);
    }
    let schema = function.take("parameters");
    tool.insert(
        "input_schema".into(),
        schema.unwrap_or_else(|| json!({"type": "object", "properties": {}})),
    );
    if let Some(strict) = function.flag("strict")? {
        tool.insert("strict".into(), json!(strict));
    }
    keep_cache_control(&mut from, &mut tool);
    function.finish()?;
    from.finish()?;
    Ok(Value::Object(tool))
}
