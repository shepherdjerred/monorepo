use super::{Failure, Reading};
use agent_chat_core::UsageWindow;
use serde_json::Value;
use std::collections::HashSet;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

fn stamp(v: &Value) -> Result<Option<u64>, Failure> {
    if v.is_null() {
        return Ok(None);
    }
    if let Some(s) = v.as_u64() {
        return Ok(Some(s));
    }
    v.as_str()
        .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
        .and_then(|v| u64::try_from(v.unix_timestamp()).ok())
        .map(Some)
        .ok_or(Failure::Invalid)
}
fn pct(v: &Value) -> Result<Option<f64>, Failure> {
    if v.is_null() {
        return Ok(None);
    }
    v.as_f64()
        .filter(|n| (0.0..=100.0).contains(n))
        .map(Some)
        .ok_or(Failure::Invalid)
}
fn nonempty(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.trim().is_empty())
}
fn finish(windows: Vec<UsageWindow>, observed: Option<u64>) -> Result<Reading, Failure> {
    if windows.is_empty() {
        return Err(Failure::NoWindows);
    }
    Ok(Reading::Windows(windows, observed))
}
pub(super) fn muse(value: &Value) -> Result<Reading, Failure> {
    if value["schemaVersion"] != 1 {
        return Err(Failure::Unsupported);
    }
    let a = &value["allowance"];
    let mut windows = vec![];
    for (id, label) in [("window", "Current window"), ("weekly", "Weekly")] {
        let row = &a[id];
        let used_percent = pct(&row["usedPercent"])?;
        let resets_at = stamp(&row["resetsAtMs"])?.map(|ms| ms / 1000);
        if used_percent.is_some() || resets_at.is_some() {
            windows.push(UsageWindow {
                id: id.into(),
                label: label.into(),
                used_percent,
                resets_at,
                ..Default::default()
            });
        }
    }
    finish(windows, stamp(&a["asOfMs"])?.map(|ms| ms / 1000))
}
fn period(minutes: Option<u64>, fallback: &str) -> String {
    match minutes {
        Some(10080) => "Weekly".into(),
        Some(n) if n > 0 && n % 1440 == 0 => format!("{}-day", n / 1440),
        Some(n) if n > 0 && n % 60 == 0 => format!("{}-hour", n / 60),
        Some(n) if n > 0 => format!("{n}-minute"),
        _ => fallback.into(),
    }
}
pub(super) fn codex(value: &Value) -> Result<Reading, Failure> {
    let mut windows = vec![];
    let mut seen = HashSet::new();
    let mapped = value["rateLimitsByLimitId"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(id, v)| (id.as_str(), v));
    for (key, bucket) in mapped.chain(std::iter::once(("codex", &value["rateLimits"]))) {
        if bucket.is_null() {
            continue;
        }
        let id = nonempty(&bucket["limitId"]).unwrap_or(key);
        let model = nonempty(&bucket["normalModelSlug"]);
        for (window, fallback) in [
            ("primary", "Primary window"),
            ("secondary", "Secondary window"),
        ] {
            let w = &bucket[window];
            if w.is_null() {
                continue;
            }
            let used_percent = pct(&w["usedPercent"])?;
            let resets_at = stamp(&w["resetsAt"])?;
            let key = format!("{id}/{window}");
            if (used_percent.is_none() && resets_at.is_none()) || !seen.insert(key.clone()) {
                continue;
            }
            let mut label = period(w["windowDurationMins"].as_u64(), fallback);
            if id != "codex" || model.is_some() {
                label = format!(
                    "{} · {label}",
                    nonempty(&bucket["limitName"]).or(model).unwrap_or(id)
                );
            }
            windows.push(UsageWindow {
                id: key,
                label,
                model: model.map(str::to_owned),
                surface: (id != "codex" && model.is_none()).then(|| id.to_owned()),
                used_percent,
                resets_at,
                ..Default::default()
            });
        }
    }
    finish(windows, None)
}
fn scope(v: &Value) -> Option<&str> {
    nonempty(&v["id"])
        .or_else(|| nonempty(&v["display_name"]))
        .or_else(|| nonempty(v))
}
pub(super) fn claude(value: &Value) -> Result<Reading, Failure> {
    let rates = &value["rate_limits"];
    if value["rate_limits_available"] == false || rates.is_null() {
        return Err(Failure::Offline);
    }
    let mut windows = vec![];
    let mut seen = HashSet::new();
    for row in rates["limits"].as_array().into_iter().flatten() {
        let Some(kind) = nonempty(&row["kind"]) else {
            continue;
        };
        let model = scope(&row["scope"]["model"]);
        let surface = scope(&row["scope"]["surface"]);
        let group = nonempty(&row["group"]).unwrap_or("");
        let id = format!(
            "{group}/{kind}/{}/{}",
            model.unwrap_or(""),
            surface.unwrap_or("")
        );
        let used_percent = pct(&row["percent"])?;
        let resets_at = stamp(&row["resets_at"])?;
        if (used_percent.is_none() && resets_at.is_none()) || !seen.insert(id.clone()) {
            continue;
        }
        let mut label = match kind {
            "session" => "Session".into(),
            "weekly_all" | "weekly_scoped" => "Weekly".into(),
            s => s.replace('_', " "),
        };
        for part in [
            nonempty(&row["scope"]["model"]["display_name"]).or(model),
            nonempty(&row["scope"]["surface"]["display_name"]).or(surface),
        ]
        .into_iter()
        .flatten()
        {
            label.push_str(" · ");
            label.push_str(part);
        }
        windows.push(UsageWindow {
            id,
            label,
            active: row["is_active"].as_bool(),
            model: model.map(str::to_owned),
            surface: surface.map(str::to_owned),
            used_percent,
            resets_at,
        });
    }
    // The structured limits list is authoritative. Older CLIs expose the
    // same periods as top-level windows instead. Ignore reset-credit ledgers.
    if !rates["limits"].is_array() {
        for (key, row) in rates.as_object().into_iter().flatten() {
            let (label, model) = match key.as_str() {
                "five_hour" => ("5-hour".into(), None),
                "seven_day" => ("Weekly".into(), None),
                s if s.starts_with("seven_day_")
                    && (row.get("utilization").is_some() || row.get("resets_at").is_some()) =>
                {
                    (format!("Weekly · {}", &s[10..]), Some(s[10..].to_owned()))
                }
                _ => continue,
            };
            let used_percent = pct(&row["utilization"])?;
            let resets_at = stamp(&row["resets_at"])?;
            if used_percent.is_some() || resets_at.is_some() {
                windows.push(UsageWindow {
                    id: key.clone(),
                    label,
                    model,
                    used_percent,
                    resets_at,
                    ..Default::default()
                });
            }
        }
    }
    finish(windows, None)
}
