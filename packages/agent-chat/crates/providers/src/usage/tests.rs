use super::*;
use anyhow::{Context, Result, ensure};
use serde_json::json;

fn values(read: Result<Reading, Failure>) -> Result<Vec<UsageWindow>> {
    if let Ok(Reading::Windows(windows, _)) = read {
        Ok(windows)
    } else {
        anyhow::bail!("no reported windows")
    }
}
#[test]
fn provider_windows_and_scope_are_not_invented_or_duplicated() -> Result<()> {
    let data = json!({"limitId":"codex","primary":{"windowDurationMins":300,"usedPercent":10,"resetsAt":88}});
    let scoped = json!({"limitId":"model-q","normalModelSlug":"q","secondary":{"usedPercent":20,"windowDurationMins":10080,"resetsAt":100}});
    let codex = values(decode::codex(
        &json!({"rateLimits":data,"rateLimitsByLimitId":{"codex":data,"alias":scoped}}),
    ))?;
    assert_eq!(codex.len(), 2);
    assert!(
        codex
            .iter()
            .any(|w| w.label == "5-hour" && w.used_percent == Some(10.) && w.model.is_none())
    );
    assert!(
        codex
            .iter()
            .any(|w| w.model.as_deref() == Some("q") && w.resets_at == Some(100))
    );
    let claude = values(decode::claude(
        &json!({"rate_limits_available":true,"rate_limits":{"limits":[{"kind":"weekly_all","percent":30,"resets_at":"2026-01-01T00:00:00Z"},{"kind":"weekly_scoped","percent":95,"is_active":false,"scope":{"model":{"id":"opus","display_name":"Opus"},"surface":{"id":"cowork"}}}],"seven_day":{"utilization":30}}}),
    ))?;
    assert_eq!(claude.len(), 2);
    assert_eq!(claude[0].resets_at, Some(1_767_225_600));
    assert_eq!(claude[1].active, Some(false));
    assert_eq!(claude[1].model.as_deref(), Some("opus"));
    assert_eq!(claude[1].surface.as_deref(), Some("cowork"));
    assert!(matches!(
        decode::claude(&json!({"rate_limits":{"limits":[],"five_hour":{"utilization":80}}})),
        Err(Failure::NoWindows)
    ));
    let muse = decode::muse(
        &json!({"schemaVersion":1,"allowance":{"asOfMs":1234000,"window":{"usedPercent":1.25,"resetsAtMs":971000},"weekly":{"usedPercent":null,"resetsAtMs":1135000}}}),
    );
    assert!(
        matches!(muse,Ok(Reading::Windows(ref rows,Some(1234))) if rows.len()==2 && rows[0].resets_at==Some(971) && rows[1].used_percent.is_none())
    );
    assert!(matches!(
        decode::muse(&json!({"schemaVersion":1,"allowance":null})),
        Err(Failure::NoWindows)
    ));
    assert!(matches!(
        decode::claude(&json!({"rate_limits":{"seven_day":{"utilization":130}}})),
        Err(Failure::Invalid)
    ));
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn no_turn_codex_reads_are_coalesced_and_stale_usage_cannot_cross_workspaces() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};
    let dir = tempfile::tempdir()?;
    let exe = dir.path().join("codex");
    // This peer rejects thread/start, turn/start, and every other unrecognized RPC.
    fs::write(
        &exe,
        r#"#!/bin/sh
dir=$(/usr/bin/dirname "$0")
while IFS= read -r line; do
    case "$line" in
        *'"method":"initialize"'*) echo '{"id":1,"result":{}}' ;;
        *'"method":"initialized"'*) ;;
        *'"method":"account/read"'*)
            account=$(/bin/cat "$dir/account")
            if [ -z "$account" ]; then echo '{"id":2,"result":{"account":null}}'; else
              printf '{"id":2,"result":{"userId":"same-user","account":{"type":"chatgpt","planType":"plus"},"workspaceRouting":{"chatgptAccountId":"%s"}}}\n' "$account"
            fi ;;
        *'"method":"account/rateLimits/read"'*)
            echo called >> "$dir/reads"
            /bin/sleep 0.15
            /bin/cat "$dir/result"
            echo ;;
        *) exit 92 ;;
    esac
done"#,
    )?;
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o700))?;
    fs::write(dir.path().join("account"), "first")?;
    fs::write(
        dir.path().join("result"),
        r#"{"id":3,"result":{"accountId":"first","rateLimits":{"primary":{"usedPercent":31,"windowDurationMins":300}}}}"#,
    )?;
    let registry = Registry::discover_with_path(dir.path().as_os_str().to_owned());
    let (a, b) = tokio::join!(registry.usage("codex", true), registry.usage("codex", true));
    let a = a.context("first usage")?;
    assert_eq!(a.status, UsageStatus::Current);
    assert_eq!(Some(&a), b.as_ref());
    assert_eq!(
        fs::read_to_string(dir.path().join("reads"))?
            .lines()
            .count(),
        1
    );
    assert_eq!(registry.usage("codex", false).await.as_ref(), Some(&a));
    assert_eq!(
        fs::read_to_string(dir.path().join("reads"))?
            .lines()
            .count(),
        1
    );
    fs::write(
        dir.path().join("result"),
        r#"{"id":3,"error":{"code":-32000,"message":"private server diagnostic"}}"#,
    )?;
    let (cached, forced) = tokio::join!(
        registry.usage("codex", false),
        registry.usage("codex", true)
    );
    assert_eq!(cached.as_ref(), Some(&a));
    let stale = forced.context("stale")?;
    assert_eq!(stale.status, UsageStatus::Stale);
    assert_eq!(stale.windows, a.windows);
    assert_eq!(stale.observed_at, a.observed_at);
    assert!(!serde_json::to_string(&stale)?.contains("private server diagnostic"));
    assert_eq!(registry.usage("codex", false).await, Some(stale));
    fs::write(dir.path().join("account"), "second")?;
    let switched = registry
        .usage("codex", false)
        .await
        .context("switched account")?;
    assert_eq!(switched.status, UsageStatus::Unavailable);
    assert!(switched.windows.is_empty() && switched.observed_at.is_none());
    fs::write(dir.path().join("account"), "")?;
    assert!(
        registry
            .usage("codex", true)
            .await
            .context("signed out")?
            .windows
            .is_empty()
    );
    Ok(())
}

#[tokio::test]
#[cfg(unix)]
async fn claude_uses_only_control_frames_and_rejects_unsupported_and_changed_accounts() -> Result<()>
{
    use std::{fs, os::unix::fs::PermissionsExt};
    let dir = tempfile::tempdir()?;
    let exe = dir.path().join("claude");
    fs::write(
        &exe,
        r#"#!/bin/sh
dir=$(/usr/bin/dirname "$0")
if [ "$*" = "auth status --json" ]; then
  org=$(/bin/cat "$dir/org")
  printf '{"loggedIn":true,"authMethod":"claude.ai","email":"fixture@example.invalid","orgId":"%s","orgName":"fixture","subscriptionType":"pro"}\n' "$org"
  exit 0
fi
case "$*" in *--no-session-persistence*) ;; *) exit 90 ;; esac
while IFS= read -r line; do
  case "$line" in
    *'"type":"control_request"'*) ;;
    *) echo unexpected >> "$dir/invalid"; exit 91 ;;
  esac
  case "$line" in
    *'"subtype":"initialize"'*)
      echo '{"type":"control_response","response":{"subtype":"success","request_id":"identity","response":{"account":{"email":"fixture@example.invalid","organization":"fixture"}}}}' ;;
    *'"subtype":"get_usage"'*)
      echo called >> "$dir/reads"
      if [ -f "$dir/change-during-read" ]; then echo org-c > "$dir/org"; fi
      /bin/cat "$dir/result"
      echo ;;
    *) echo unexpected >> "$dir/invalid"; exit 92 ;;
  esac
done"#,
    )?;
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o700))?;
    let result = dir.path().join("result");
    let org = dir.path().join("org");
    fs::write(&org, "org-a")?;
    fs::write(
        &result,
        r#"{"response":{"subtype":"success","request_id":"allowance","response":{"rate_limits_available":true,"rate_limits":{"limits":[{"kind":"weekly_all","percent":37}]}}}}"#,
    )?;
    let registry = Registry::discover_with_path(dir.path().as_os_str().to_owned());
    let current = registry.usage("claude", true).await.context("current")?;
    assert_eq!(current.windows[0].used_percent, Some(37.));
    fs::write(
        &result,
        r#"{"response":{"subtype":"error","request_id":"allowance","error":"temporarily offline"}}"#,
    )?;
    assert_eq!(
        registry
            .usage("claude", true)
            .await
            .context("outage")?
            .status,
        UsageStatus::Stale
    );
    // Display names can collide. Only a newly verified stable organization ID can reuse usage.
    fs::write(&org, "org-b")?;
    let switched = registry.usage("claude", false).await.context("switched")?;
    assert_eq!(switched.status, UsageStatus::Unavailable);
    assert!(switched.windows.is_empty());
    fs::write(
        &result,
        r#"{"response":{"subtype":"error","request_id":"allowance","error":"Unknown control request subtype"}}"#,
    )?;
    let old = registry.usage("claude", true).await.context("old CLI")?;
    assert_eq!(old.status, UsageStatus::Unsupported);
    assert!(old.windows.is_empty());
    fs::write(dir.path().join("change-during-read"), "")?;
    fs::write(
        &result,
        r#"{"response":{"subtype":"success","request_id":"allowance","response":{"rate_limits":{"limits":[{"kind":"session","percent":99}]}}}}"#,
    )?;
    let raced = registry
        .usage("claude", true)
        .await
        .context("concurrent switch")?;
    assert_eq!(raced.status, UsageStatus::Unavailable);
    assert!(
        raced.windows.is_empty() && raced.message.as_deref() == Some(Failure::Changed.message())
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("reads"))?
            .lines()
            .count(),
        5
    );
    assert!(!dir.path().join("invalid").exists());
    Ok(())
}

#[tokio::test]
#[ignore = "reads signed-in local CLIs without creating threads or submitting prompts"]
async fn signed_in_subscription_usage_reads_no_model_turn() -> Result<()> {
    let registry = Registry::discover();
    for provider in ["codex", "claude", "muse"] {
        let value = registry
            .usage(provider, true)
            .await
            .context("known provider")?;
        println!(
            "{provider}: {:?}, {} windows, {}",
            value.status,
            value.windows.len(),
            value.message.as_deref().unwrap_or("reported")
        );
        if provider != "muse" {
            ensure!(
                value.status == UsageStatus::Current,
                "{provider}: {:?}",
                value.message
            );
        }
    }
    Ok(())
}
