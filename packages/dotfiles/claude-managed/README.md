# Claude Code — managed settings (`claude-managed/`)

Durable Claude Code configuration that the runtime must **not** be able to
overwrite, split out of the churny user settings file.

## Why this exists

Claude Code rewrites session state — `model`, `effortLevel`, fast mode — straight
back into `~/.claude/settings.json` every time you run `/model` or `/effort`.
When that file was chezmoi-managed, every model switch produced drift and risked
`chezmoi re-add` snapshotting a transient model into the source of truth.

The **managed settings** tier is the one config layer the runtime never writes,
and it sits at the top of the precedence chain:

```
managed (this dir)  >  CLI args  >  project local  >  project  >  user (~/.claude/settings.json)
```

Managed permission rules are also **authoritative**: a `deny` here cannot be
overridden by any lower tier — not even in `bypassPermissions` mode. So the
destructive-command denylist becomes a hard floor rather than a soft default.

## The denylist

The deny rules are generated. Edit `../agent-policy/denied-commands.json`, then
run `bun packages/dotfiles/scripts/agent-policy.ts` to rewrite both this file's
`permissions.deny` and the Codex rules in `../private_dot_codex/rules/safety.rules`.
The package test fails when either output drifts from the source.

The list holds only commands that are catastrophic **and** have no legitimate
agent use: privilege escalation, force-deleting `/`, erasing disks,
deleting Kubernetes namespaces or CRDs, resetting Talos nodes, removing the
Argo CD cluster, unsanctioned pruned syncs (release-root prunes through its own
script), deleting GitHub repositories, 1Password vaults or Cloudflare zones,
and reading Keychain secrets directly. Anything recoverable or occasionally
legitimate stays allowed. There are no `ask` rules: agents run unattended, an
ask still prompts in bypass mode, and non-interactive runs deny it outright.

Prefix rules are a guard against the form an agent usually writes, not a
security boundary. Flags placed before a subcommand
(`kubectl --context x delete ns foo`) or a `bash -c` wrapper get past Claude's
matcher, and Codex only matches a strict positional prefix of plain words. A
`~` or `$HOME` argument makes Codex match the whole script instead, so neither
tool's list covers deleting the home directory. Claude's built-in critical-path
check still prompts for that, and denies it in non-interactive runs.

## Dangerous-rm prompts

Claude Code asks before any command it cannot parse, and before an `rm` on a
critical path, even in `bypassPermissions` mode. That stalls unattended agents.
Its off switch, `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS`, has no
effect while a deny rule covers Bash, and the denylist above does.

A `PermissionRequest` hook in the user settings answers those prompts instead:
`~/.local/share/agent-rm-guard.ts`, on macOS, Linux, and Windows. It approves
the command, or denies an `rm` whose visible target could be a critical folder
and tells the agent how to rewrite it. It acts only in `bypassPermissions` mode,
so plan mode and `AGENT_SAFE=1` still ask. The check reads command text: it
guards against mistakes and is not a security boundary. An `ask` rule for Bash
would also be answered by this hook, so use `deny` rules.

## The split

| Config                                                                                                         | Lives in                              | Managed by                                                                                                  | Rationale                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permissions.deny`                                                                                             | **managed** (`managed-settings.json`) | generated from `agent-policy/` + install script                                                             | The enforcement policy — un-overridable safety rails. Rules merge across tiers; `deny` always wins.                                                                                                                                                                                                                                                                 |
| `env`                                                                                                          | **managed** (`managed-settings.json`) | this dir + install script                                                                                   | Plain tool defaults for agent shells: `EDITOR=true`, `PAGER=cat`, and `GIT_CONFIG_GLOBAL` pointing at a curated agent gitconfig (`~/.config/agent/gitconfig`, no delta pager / difftastic external diff, while sharing `~/.config/gh` credentials and git-spice settings). Modern tools (bat, eza, fd, nvim) stay on `PATH` as opt-in; nothing here restricts them. |
| `enabledPlugins`                                                                                               | **managed** (`managed-settings.json`) | this dir + install script                                                                                   | Declarative plugin set. Managed **replaces** (does not merge) the user list, so `/plugin` UI toggles are intentionally inert — edit `managed-settings.json` + reinstall to change plugins.                                                                                                                                                                          |
| `permissions.defaultMode: bypassPermissions`                                                                   | user (`~/.claude/settings.json`)      | seeded from `settings.user-reference.json`                                                                  | Kept user-side, though managed scope now supports it too. The agent wrappers also pass the bypass flag. `deny` stays enforced regardless.                                                                                                                                                                                                                           |
| Prefs: `editorMode`, `tui`, `theme`, `feedbackDrafts`, `skip*`, `autoMemoryEnabled`, `permissions.defaultMode` | user (`~/.claude/settings.json`)      | merged by `private_dot_claude/modify_private_settings.json.tmpl` from `agent-policy/agent-preferences.json` | Durable personal prefs stay synced across MacBook, Karpathy, and Windows while leaving runtime-churned keys untouched; `/config` keeps working normally.                                                                                                                                                                                                            |
| Opus 5.6 effort (`modelSettings.claude-opus-5-6`)                                                              | user (`~/.claude/settings.json`)      | merged by the same `modify_` script                                                                         | Reset to `medium` on every apply; `/effort` changes it only until then.                                                                                                                                                                                                                                                                                             |
| `model`, `effortLevel`, other `modelSettings`, fast mode                                                       | user (churned by the runtime)         | **untouched** by the `modify_` script                                                                       | These float freely and never produce chezmoi drift.                                                                                                                                                                                                                                                                                                                 |

Durable user preferences in `~/.claude/settings.json` are merged via
`private_dot_claude/modify_private_settings.json.tmpl` from the shared
`../agent-policy/agent-preferences.json` source of truth (echoing the file
unchanged when all managed keys already match, so runtime `model` /
`effortLevel` churn creates no chezmoi drift, except on Opus 5.6). `settings.user-reference.json`
remains as a reference snapshot.

**Boilerplate is intentionally omitted.** These files carry only settings that
deviate from Claude Code's defaults. Dropped: `hooks: {}` (already the default)
and `permissions.allow` (a no-op under `bypassPermissions` — the allow list is
never consulted when everything not denied/asked is already permitted).

## Files

The managed `SessionStart`, `SubagentStart`, `SubagentStop`, and `SessionEnd`
hooks run `toolkit agent identity-hook claude-code` (3 seconds, or 8 for
`SubagentStart`, so an offline or missing `toolkit` never blocks Claude Code) to persist the native
session ID and exact transcript path in `CLAUDE_ENV_FILE` and report session
and subagent lifecycle updates to the Central Agent Registry. It appends its exports and
leaves other hooks intact. Install a toolkit build containing `agent` before
installing this policy, then restart Claude Code to load it.

- `managed-settings.json` — the authoritative policy (permissions + plugins).
  Its `permissions.deny` array is generated; edit `../agent-policy/` instead.
- `settings.user-reference.json` — seed/backup for `~/.claude/settings.json`.
- `install-managed-settings.sh` — validates + installs the policy (needs sudo).

## Install / update the policy

Chezmoi installs the policy automatically on macOS through
`run_onchange_after_install-claude-managed-settings.sh.tmpl`. The hook runs on
the first apply and whenever `managed-settings.json` changes. Because the
destination is system-wide, `chezmoi apply` prompts for administrator access.

To install it directly without Chezmoi:

```bash
cd packages/dotfiles/claude-managed
./install-managed-settings.sh          # validates JSON, sudo-installs to the system path
# restart Claude Code, then run /status to confirm the managed source is active
```

Destination (macOS): `/Library/Application Support/ClaudeCode/managed-settings.json`
(root:wheel, mode 644). To change the policy, edit `managed-settings.json` (or
the shared denylist source, then regenerate) and re-run the script.

## New-machine bootstrap

1. `chezmoi apply` merges user settings and installs the managed policy after
   prompting for sudo. Existing user settings are preserved.
2. Start Claude Code; adjust `model` / `effortLevel` freely — they stay local,
   except Opus 5.6 effort, which each apply resets to `medium`.
3. Log in to GitHub CLI (`gh auth login --hostname github.com --git-protocol https --web`)
   and switch git-spice to CLI auth (`git-spice auth login --refresh`, then
   choose **CLI**) so git, `gh`, and `git-spice` share the same keyring login.

## Recovery

A bad managed policy is fully recoverable — there is no secondary cache for a
local managed file. Claude Code re-reads it at launch:

```bash
sudo rm "/Library/Application Support/ClaudeCode/managed-settings.json"
```

## Precedence & merge reference

<https://code.claude.com/docs/en/settings> · permission-rule precedence:
`deny` → `ask` → `allow`, evaluated across all tiers together (unless
`allowManagedPermissionRulesOnly` is set — it is **not** set here, so user/project
rules still apply alongside these).
