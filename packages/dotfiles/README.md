# dotfiles

Chezmoi source tree for dotfiles, shell configuration, macOS defaults, and
machine bootstrap (`install.sh`, `install_macos.sh`), plus a small Bun scripts
package (`bun run test` covers `scripts/`). Preview and apply intentional source
changes to exact live targets, then verify a clean targeted diff. See the
[chezmoi reconciliation steps](dot_agents/skills/chezmoi-helper/SKILL.md#reconciling-source-and-live-state).

For macOS open-file exhaustion, follow [How to persist higher file limits](macos-file-limits/README.md).

The Windows PC uses a separate source, [dotfiles-windows](../dotfiles-windows/).

## Update command

`~/bin/update.ts` runs `chezmoi update --init` before package maintenance.
This pulls the source, regenerates the chezmoi config using the recorded machine
profile, and applies once. Local file conflicts still prompt for a decision;
the command does not force-overwrite changes. A failed apply stops maintenance.

On macOS the updater refreshes Toolkit from the configured checkout when its
installed build differs, then upgrades Toolkit's browser runtime. The final
`~/.local/bin/update-status` report lists pending Homebrew and Apple software
updates and compares Tailscale's installed client with its running daemon. The
report also runs on its own, including on `assistant-host`. It makes no package,
service, or OS changes. Pending items are reported without a failure exit;
failed checks exit nonzero. OS installs, reboots, and daemon restarts are
separate operations.

The managed Brewfiles define packages for multiple machine profiles. To
inspect a workstation's installed packages, run `~/bin/write_brewfile.sh`
and save its output to a temporary file. Review the diff against
`.Brewfile_darwin` or `.Brewfile_linux`, apply the intended entries to the
managed file, and run `bun run test` from this directory before submitting
the change.

The macOS LaunchAgent hook validates each installed plist and checks its exact
`gui/<uid>/<label>` service before reloading it, waiting for `bootout` teardown
to finish before calling `bootstrap`. The caller's launchd session can differ
from that GUI domain, especially over SSH. The GUI login must exist before the
hook can load its agents.

On all macOS profiles, `chezmoi apply` checks Spotlight indexing on every
mounted volume. If indexing is enabled, the hook tries to turn it off without
prompting. If administrator access is required, it prints `sudo mdutil -a -i off`
for you to run. Verify the volume statuses with `mdutil -as`.

## Anthropic API access in Fish

On the workstation, run `with-anthropic <command> [args...]` for an external
tool that needs the Anthropic API. It sets `ANTHROPIC_BASE_URL` to the LLM
gateway's Anthropic route and `ANTHROPIC_API_KEY` to the developer gateway key
from 1Password, so the tool must honor `ANTHROPIC_BASE_URL`. It needs the
tailnet. Coding-agent wrappers still use subscription logins.

## Personal credentials in Fish

On a brokered macOS workstation, use `with-home-assistant <command> [args...]`
for a command that needs `HASS_TOKEN`, or `with-openai <command> [args...]`
for a command that needs the personal `OPENAI_API_KEY`. The commands use the
desktop 1Password CLI integration. Approve its prompt if requested. Each
credential is provided to the requested process through `op run`. Routine
model calls continue through the LLM gateway.

## Agent wrappers

`~/.local/share/agent-bin` holds one POSIX `sh` wrapper per coding-agent CLI:
`claude`, `codex`, `agy`, `grok` (also as `agent`), and `muse`. fish, zsh
(`.zshenv` and `.zlogin`), and login bash (`.bash_env`) move
the directory to the front of `PATH`, so typed commands, scripts, and Herdr
panes all run the same wrapper. Bash scripts read `.bash_env` through
`BASH_ENV`; there it only adds the directory when `PATH` lacks it, so a
virtualenv or stub at the front of `PATH` keeps priority.

Each wrapper execs `agent-exec`, which:

- removes direct provider API keys and the homelab service tokens, so agents
  always use their subscription logins;
- sets the plain-output agent gitconfig (`~/.config/agent/gitconfig`, sharing
  the normal `~/.config/gh` login), exports `AGENT_CLI`, `AI_AGENT`, and a
  per-launch `AGENT_LAUNCH_ID` UUID, and sets no-op editors and pagers;
- adds the agent's approval and sandbox bypass flags, unless `AGENT_SAFE=1`;
- runs the next binary of that name on `PATH` after the wrapper directory,
  passing every argument through, so `codex resume` and `claude --resume`
  work unchanged;
- routes the agent through llm-proxy when `toolkit llm proxy` is enabled. A Grok
  launch then stops any `agent-host` daemon that was started without the proxy,
  because it would keep serving requests directly.

When the gateway is unavailable, run `NO_GATEWAY=1 codex resume` or
`NO_GATEWAY=1 claude --resume` from the same worktree. The new launch uses
the existing subscription directly. Omit the variable to return to the
gateway. Grok uses a separate leader socket for direct launches.

The `ant` and `browser-use` wrappers use `proxy-exec`, which adds only the
llm-proxy variables. On macOS `ant` still goes direct, because its Go version
cannot trust the gateway CA (see the toolkit README). The `llm-proxy-setup`
chezmoi hook syncs the gateway CA and enables the proxy on a new machine. It
leaves an existing choice alone, so `toolkit llm proxy disable` survives later
applies.

`AGENT_SAFE=1` also overrides persisted bypass settings: Antigravity uses
request-review and the terminal sandbox, Claude and Grok use their explicitly
selected permission mode or default to asking, and Codex uses on-request
approvals with a read-only sandbox. Conflicting bypass arguments are rejected.

| Wrapper         | Bypass flags                                      |
| --------------- | ------------------------------------------------- |
| `claude`, `agy` | `--dangerously-skip-permissions`                  |
| `codex`         | none; `~/.codex/config.toml`                      |
| `grok`, `agent` | `--permission-mode auto` plus `[permission] deny` |
| `muse`          | `--yolo --disable-sandbox`                        |

Muse selects Catppuccin Latte or Mocha for the current macOS appearance.
The Codex wrapper passes `--no-daemon` once so commands run inside Herdr.

### Shared coding-agent preferences

Durable per-agent preferences (vim mode, system-synced/Catppuccin themes,
memory and telemetry opt-outs, and bypass defaults) live in
[`agent-policy/agent-preferences.json`](agent-policy/agent-preferences.json)
and are applied through byte-preserving chezmoi `modify_` scripts across
macOS/Linux (`.chezmoitemplates/modify-{json,toml}.py.tmpl`) and Windows
(`../dotfiles-windows/.chezmoitemplates/modify-{json,toml}.ps1.tmpl`). Runtime
keys such as trusted workspaces and caches remain local. Codex and Claude Code
model and reasoning defaults are managed across hosts, so an apply resets a
`/model` or default-model `/effort` choice. Claude Code saves effort per model:
add a `modelSettings` entry when the `opus` alias moves to a new release.
Explicit launch options take precedence for that session.

### Coding-agent status lines

New CLI sessions pick up the footer settings after a dotfiles update.
The values come from the active session, so changes made with `/model` or
`/effort` appear as the provider updates its footer.

- Claude Code, Antigravity CLI, and Grok Build share a footer formatter. It
  displays the reported model, effort, and context used, and shows estimated
  USD cost once the provider reports a positive estimate. Grok measures cost
  from the start of the current process, including when resuming a session.
- The Codex footer shows model, reasoning effort, and context used. Estimated
  thread cost appears when Enterprise billing data is available.
- The Muse Code HUD enables model, effort, cost, and context.

### Herdr agent usage

Open **Usage** beside **Files** and **Changes** to see each agent’s model,
effort, context usage, and estimated cost. Expand an agent for the metric source
and any shared account limits. A cost marked **API equivalent** estimates what
the reported tokens would cost at API rates. The details indicate when the
provider’s estimate covers only the current process.

Herdr reads usage through the installed `toolkit` on each agent’s machine.
After updating toolkit and dotfiles there, start a new managed agent session
to pick up the launch binding and status-line settings. In Codex, use `/hooks`
to trust the managed identity hook. Model and effort can be marked **At launch**
until the client reports them. If the active session or quota account is
ambiguous, Usage leaves that data unavailable.

### Machine load, chat filter and suggested agent

With more than one machine, the sidebar shows each one's load under its name:
CPU, memory, and **Memory tight** or **Memory critical** when macOS reports
pressure. Hover for cores, free memory, active agents and battery. **Least
busy** marks the connected machine with the most room; one that is saturated or
under memory pressure is never marked. The figures come from each machine's
agent reporter through `toolkit agent queue --json`. A machine with no reading
from the last two minutes says **no data**.

The filter menu hides Antigravity chats by the quota they spend: **Antigravity
Gemini**, or **Antigravity Claude/GPT**. A chat counts by the model it reports,
else the one it was started with, else Gemini. One on an unfamiliar model stays
visible unless both are hidden. A quota that runs out hides its own chats.

The New worktree and Take over dialogs show how much of each agent's plan is
used and tag one agent **Suggested**. It is the agent auto-dispatch would pick
for a standard task, and it never changes the selected row. A window that has
reset since it was read says **out of date**, and that agent isn't suggested.

## New worktree dialog

The Herdr `my-worktree` mod's New dialog takes the agent's first message
instead of a branch name. Pick an installed agent and, for agents that
take them, a mode, model and effort: click a chip, or step it with ⌥M, ⌥O and
⌥E. **Plan** (⌥P) starts the agent in Plan mode at a higher effort in one
click, and a second click goes back. A muted chip shows the managed default:

| Agent       | Default             | Plan effort |
| ----------- | ------------------- | ----------- |
| Claude Code | Opus, medium        | extra-high  |
| Codex       | GPT-6.2 Sol, medium | extra-high  |
| Antigravity | Gemini Neon, medium | extra-high  |
| Grok        | its own             | extra-high  |

Once you approve the plan, the agent implements it at its default effort:

- Codex has a setting for this, and it applies wherever you switch to Plan.
- Claude Code uses the `plan-effort` mod in `~/.local/share/claude-mods`, which
  raises each plan-mode request to extra-high. It also applies when you switch
  to Plan with **Shift+Tab**. Sub-agents keep their own effort.
- Antigravity starts on its Orchestrator model, which plans at extra-high and
  hands the work to medium. It plans briefly before each later message too.
  This applies only to a session that a Herdr dialog starts in Plan, and a
  model you pick there keeps the effort in its name.
- Grok cannot switch, so a session started in Plan stays at extra-high.

Model lists come from each CLI's own catalog and are cached; choices are
remembered per agent. Plan modes run with `AGENT_SAFE=1`, so the wrapper adds
no bypass flag that would contradict them. In Claude Code, approving the plan
with the first choice switches the session to bypass mode.

For Codex, click **Plan**. Herdr opens Codex without a prompt,
switches to Plan with **Shift+Tab** and checks the mode in the footer before
sending the first message. If it cannot confirm Plan, it leaves the message
unsent and reports the failure. Turning off **Send as first message** still
opens Codex in Plan mode.

On Windows, take a snip with **Win+Shift+S**, then press **Ctrl+V** in the
first message. Each paste adds a numbered **Image** marker. Delete a marker
to omit that image. Herdr saves the PNG in the Windows temporary folder and
copies it to `~/.cache/herdr` on a remote agent's machine only on submission.
Deleted markers can be restored with Undo while the dialog is open. Closing
the dialog removes draft PNGs, keeping only those handed to a local agent.
Codex in Default mode receives image attachments. In Plan mode an image on
the command line would start a turn too early, so Herdr sends the screenshot
paths in the first message, as it does for other agents. Keep **Send as
first message** on to include images.

Enter starts `~/bin/herdr-new-worktree` and closes the dialog. The detached
worker names a branch and title with one OpenAI Responses call through the LLM
gateway. On HTTP 429 it generates a `worktree-<id>` branch and matching title
locally. It allocates the checkout on the
space's machine and opens a background space with the title and first
message. The current terminal keeps keyboard focus. A generated branch or
folder collision adds a numeric suffix. A given `{ branch }` skips naming,
opens an unnamed space, and preserves that branch's history if it exists.

MacBook, Karpathy, and the Windows desktop maintain three Git-only staged
monorepo worktrees. The login job seeds the pool and claims trigger a host-local
background refill. The worker fetches `origin/main` before allocating a new
branch. If the pool is empty it creates the checkout from the fetched commit.
If fetching fails it reports the error and leaves the request unlaunched.
Staged checkouts are hidden in Herdr's picker and Git-locked against ordinary
cleanup. A dirty or ambiguous checkout is preserved. Inspect the latest
seed and refill results in `~/.local/state/herdr-worktree/pool.log` on the
target host. To seed manually, run `~/bin/herdr-worktree-pool --seed` on macOS
or `bun ~/bin/herdr-worktree-pool.ts --seed` on Windows.

On a Mac, the checkout a request ends up with then shares its unchanged files
with the main checkout. Each new pool slot does too, right after it is staged:
the pool worker starts `~/.local/bin/toolkit tend dedupe --worktree <path>
--apply --no-refresh --lock-wait 15m` in the background, which replaces them
with APFS clones and queues behind any other tend run. A claim moves the slot
to its branch's folder, and the sharing record is kept by path, so the new-worktree
worker starts one more pass there; `git switch -c` leaves unchanged files
alone, so the slot's clones stay shared. Nothing waits on it, and it is skipped
off macOS or when toolkit is missing or cannot be started. For local and
remote worktrees alike, the allocating Mac starts the final pass after the
checkout is ready. The run's `events.jsonl` line records `dedupe` as `started`
or `skipped`.

On macOS, launchd runs refill and dedupe jobs independently of the Herdr
request, so they continue after a remote call returns. Each is a one-shot
`com.jerred.herdr-worktree.job.<time>-<uuid>` job in the `gui/<uid>` domain
that gets only `HOME` and `PATH` (`env -i`), discards its output, and unloads
itself when its command ends, however it ends. Its plist sits in a private
temporary folder for the moment `launchctl bootstrap` reads it. Each new
submission first unloads any of these jobs that are no longer running and are
over ten minutes old. With no GUI login on the Mac (nobody signed in) launchd
refuses the job: the dedupe is then `skipped` and a refill is logged in
`pool.log`, and the checkout or claim is unaffected. `pool.log` records
`dedupe submitted job=<label> path=<path>`; `toolkit tend` records the pass
itself in `~/.toolkit/tend/events.jsonl`, and `launchctl list | grep
herdr-worktree.job` shows any job still loaded.

While a run is in progress it writes
`~/.local/state/herdr-worktree/active/<id>.json` (the step, and the title,
branch and path once known; no message text) and deletes it when the run
finishes. The sidebar shows that file as a row under the repo.

**Remove worktree** uses the same worker. The dialog checks for changed files
and unpushed submodules, closes the space, and hands over the deletion, so it
closes at once while the sidebar shows **Removing**. If git refuses, the row
stays with the error; clicking it opens the dialog again, which repeats the
checks. The branch is kept.

Every run appends one line to `~/.local/state/herdr-worktree/events.jsonl`
without the message text. New worktree entries record elapsed milliseconds in
`ms` and individual durations in `stageMs`. A generated name has separate
`credentials` and `naming` times. The `allocation` time includes the target
host's `fetch` when needed and either `claim` for a pool hit or `checkout`.
The target reports these details on successful allocation. The `space` time
covers opening the terminal. When the worker waits for a prompt and types a
message, it also records `promptReady` and `firstMessage`. Launches that hand
the prompt straight to the agent have no separate delivery measurement.

On macOS the worker also writes to the unified log and posts a notification on
failure. `~/bin/herdr-new-worktree --status` prints the last runs and
exits non-zero when the latest failed:

```bash
/usr/bin/log show --last 1d --style compact --predicate 'eventMessage CONTAINS "herdr-worktree"'
```

On Windows, the dialog lists Herdr’s installed agents. The worker starts the agent through its
PowerShell profile wrapper and uses `agent-safe` for plan modes. The dialog starts `bun
~/bin/herdr-new-worktree.ts --request-env` as a detached Bun process, passing the
request in `HERDR_WORKTREE_REQUEST`. A failure there posts a Windows toast and
writes no unified log. [`../dotfiles-windows`](../dotfiles-windows/README.md)
links the script into `~/bin`.

## MacBook sleep in Herdr

The MacBook row in My Spaces has a sleep menu. **Awake** keeps background
work running with the lid closed, including on battery and without external
peripherals. Select **Off** to restore normal sleep. **Display** keeps the
screen on while the lid is open.

Awake uses a system-wide macOS setting. Install the helper once on the
MacBook as the account that runs Herdr. From the repository root:

```sh
/bin/bash packages/dotfiles/herdr-awake/install.sh --validate
sudo /bin/bash packages/dotfiles/herdr-awake/install.sh
```

The helper accepts requests from that account and restores normal sleep if
launchd restarts it while Awake was active. The installer can also remove it
and restore sleep with `sudo /bin/bash packages/dotfiles/herdr-awake/install.sh --uninstall`.
If an earlier version of Awake was active during the upgrade, select a mode
once in the sleep menu to retire the earlier `caffeinate` process.

## Agent menus and alerts

Right-click an agent in the Agents sidebar to rename its tab or space, rename
a parked agent, or close the named target. The menu scrolls and follows the
selection when you use the arrow keys or Home and End. Close actions from
this sidebar ask for confirmation and identify the selected target.

The personal layout's toast shows the agent and host and opens the session
when clicked. Herdr Desktop still decides when to notify you. **Settings →
Alerts** plays the completion and needs-attention sounds. Their MP3 paths
are set separately in `~/.config/herdr-app/settings.json` under `sounds.done`
and `sounds.blocked`, relative to the app's config directory.

## Session takeover

The Herdr `my-takeover` dialog hands a stalled or quota-exhausted coding-agent
session to another installed provider in the same space, or migrates the
session to another Herdr machine. Open it from the global keybind (`cmd-shift-o`
on macOS, `ctrl-alt-o` on Windows), the takeover button on an agent row in
`my-agents` (always shown when a provider is at its limit, and on hover
otherwise), or **Take over…** / **Move to machine…** in a pane, tab, space, or
agent context menu (`my-menu`).

On the same machine, the dialog excludes the current terminal's provider from
the top choices. Choosing another target machine via **Move to machine…** or the
`Machine` pill (`⌥D` on macOS, `Alt+D` on Windows) switches the dialog to
cross-machine migration: it keeps the current provider selectable (and
pre-selects it), runs a live git preflight on the source
checkout to block dirty or unpushed work, and offers the same **Plan** button and
⌥M / ⌥O / ⌥E mode, model, and effort controls as `my-worktree` plus an optional handoff note.
Enter closes the dialog immediately and starts `~/bin/herdr-takeover` detached:

1. It reads recent terminal output via `hc read --lines 200` and writes a
   handoff bundle before changing any Herdr UI state. If preparation fails,
   the source tab or pane stays untouched.
2. On the same machine, a single-pane tab opens the replacement tab (`tab.new`),
   moves it into the original tab's index (`tab.move`), and only then closes the
   old tab (`tab.close`), so a single-tab space never closes; a split tab splits
   beside the stalled pane (`pane.split`, passing the handoff prompt in `argv`)
   and closes only the stalled pane (`pane.close`). Across machines, the worker
   verifies a clean, pushed git checkout, fetches the branch from `origin` into
   a checkout or worktree on the target machine (or verifies a matching folder
   for non-git sessions), transfers the handoff bundle, opens the target space
   and agent, and closes the source pane, tab, or single-tab space once live.

A machine's core runs at most 16 `hc exec` calls at once, and Herdr windows'
git polling fills those slots in bursts. When a remote exec is refused with
`16 execs are running already`, the worker (and `herdr-new-worktree`'s remote
claim) retries with backoff until a slot frees, for up to 90 seconds.

Every run appends a summary line (without prompt or note text) to
`~/.local/state/herdr-takeover/events.jsonl` and to the macOS unified log, and
posts a macOS or Windows notification on failure. `~/bin/herdr-takeover --status`
prints the last runs and exits non-zero when the latest failed:

```bash
/usr/bin/log show --last 1d --style compact --predicate 'eventMessage CONTAINS "herdr-takeover"'
```

## Codex defaults and appearance

New sessions default to GPT-6.2 Sol with medium reasoning and extra-high
reasoning in Plan mode. Select a model or effort in Herdr to override it
for one launch. The managed configuration keeps the Vim editor, session
working directory on resume, and session ID in the footer.

Chezmoi leaves `tui.theme` unset. Codex selects Catppuccin Latte or Mocha
from the terminal background. In a direct macOS Herdr pane, the composer
and visible user messages follow appearance changes without interrupting
the conversation. Existing syntax highlighting can keep the original
colors. Use `/theme` to change it in place. The next managed configuration
apply restores automatic selection.

The Mac identity hooks in `agent-policy/codex-hooks.toml` bind the current
Herdr terminal and process to the Codex thread and transcript for Toolkit.
`SubagentStart` registers a spawned thread when its rollout records
`parent_thread_id`.
Review them in `/hooks` on a new machine. The hook keeps its historical
filename and state directory so existing trust records and usage reporting
continue to work. It never sends input or restarts a session.

## Herdr core daemon

[Herdr](https://herdr.dev)'s `hc` daemon owns every terminal and agent, and it
starts on demand. Started from a local login, it moves itself into a one-shot
launchd job and outlives whatever started it. Started from an SSH login — another
machine's `hc connect` — it runs as a child of that SSH session, and so does the
holder process that owns its terminals. Once that login ends, both are left in a
launchd Background session: agents in those terminals cannot see the login
Keychain, so Keychain-backed credentials such as the homelab 1Password service
account fail, and the terminals can die with the session. On a Mac that others
reach as a Herdr machine, that SSH client usually reconnects first after the
core goes away, so nothing else would move the core back to launchd.

On macOS the `com.jerred.herdr-core` LaunchAgent runs `~/.local/bin/herdr-core-ensure`
through a login fish shell at login and every minute:

- It starts a missing core through launchd, with an interactive login's
  environment.
- It replaces a core started from SSH with `hc server restart`. A planned
  restart keeps every running terminal in its existing holder, so a restart
  alone does not fix an SSH-born holder.
- It ends an SSH-born holder that has no terminals; the launchd core starts a
  fresh one for the next terminal.
- It never ends an SSH-born holder with live terminals, because that ends them.
  It reports that holder once, in the log and as a macOS notification. Replace
  it with `kill <holder pid>` from outside its terminals; kept terminals come
  back in a new launchd holder, and agents that registered a resume command
  (below) relaunch in place.

The script logs only what it changes or reports, to
`~/Library/Logs/herdr-core-ensure.log`.

Check ownership with `hc server status --json`: for the core `pid` and each
`holders[].pid`, `ps -E -ww -o command= -p <pid>` must not contain
`SSH_CONNECTION=`. A launchd-owned core has parent 1 and runs as
`hc --hc-launchd …`.

## Taildrop inbox

On the workstation profile, the `com.jerred.taildrop` LaunchAgent keeps
`tailscale file get --loop --conflict=rename ~/taildrop` running, so files sent
with `tailscale file cp <file> macbook:` move straight from the Taildrop inbox
into `~/taildrop`. The open-source `tailscaled` on the MacBook otherwise holds
received files until someone runs `tailscale file get`. A same-named file gets a
numbered suffix instead of being overwritten. Agent hosts only send files, so
the LaunchAgent and the `~/taildrop` directory are not installed there.

Check the receiver with `launchctl print gui/$(id -u)/com.jerred.taildrop`.

### Agents resume after a reboot

`hc` brings a kept terminal back after a reboot or core loss, but relaunches the
program in it only when that program registered a resume command through a
signed OSC 7577 report; otherwise the terminal returns as a bare shell and the
agent's conversation is left behind. No agent CLI sends that report itself, so
`~/.local/share/agent-bin/agent-exec` starts `toolkit agent resume-report`
beside every interactive agent launched inside a Herdr terminal (when
`HC_TERMINAL_ID` and `OSC7577_TOKEN` are set). It sends hc the command
`~/.local/share/agent-bin/<wrapper> --resume <id>` (`codex resume <id>`,
`muse resume <id>`) for the conversation the agent is in now, again whenever
that conversation changes, and every ten minutes. Recovery runs it through the
wrapper, so bypass flags and credential scrubbing apply as
for a normal launch. The reporter exits when the agent does, and does nothing
for one-shot launches (`-p`, `codex exec`). Windows recovery uses
the [PowerShell profile wrappers](../dotfiles-windows/README.md#agent-wrappers).

Claude Code registers from the identity hook, matched on
`AGENT_LAUNCH_ID`. The reporter reads
`~/.local/state/agent-reporter/sessions/<terminal>.json` (written by
`toolkit agent identity-hook <harness> --local-only`, which Windows installs)
and `identity-<harness>-<session>.json` (written by the hook macOS runs). An
`identity-*` file also has to name this terminal in `hcTerminal`. One match
wins, and several matches send nothing. Until a record matches, a launch line
`--resume <id>` is registered, and a later matching record replaces it.

Codex uses its hook record when the live `~/.codex/config.toml` runs
`toolkit agent identity-hook codex`, and its `state_5.sqlite` thread table
otherwise (normalizing Windows `\\?\` extended-length paths). Grok uses the
`~/.grok/active_sessions.json` entry whose pid is this agent, which follows a
new chat in the same process. Older Grok builds still use
`~/.grok/sessions/<cwd>/<id>/summary.json` (root sessions only). Antigravity
claims its launch-bound status-line record
(`~/.local/state/agent-reporter/usage/<terminal>.json`, matched on
`AGENT_LAUNCH_ID`) first, then `~/.gemini/antigravity-cli/conversation_summaries.db`
(root conversations active in the cwd since launch, which covers `-i` prompt
launches and `/resume`), and falls back to `history.jsonl`. Muse
(`session-index.db`), Antigravity's store fallbacks, and older Grok summaries
have no process id. They can share a working directory, so "the newest
conversation here" could be the other agent's. They claim a conversation only
when it is the single one active or created since this agent started, or when
the launch line named it (`--resume <id>`, `--conversation <id>`, `resume <id>`).
With two candidates the reporter sends nothing and the last record stands, so a
terminal never reopens another agent's chat; a second agent started in the same
directory within seconds of the first without a launch-bound record is the case
that goes unreported.

Check a terminal by reading `resume.words` for its address in
`~/.local/state/herdr-core/default/terminals.json` (`hc get` does not show it): it holds the registered argv
and cwd once the reporter has resolved the conversation, usually within five
seconds of launch. The reporter logs each change to
`~/.local/state/agent-resume/<terminal>.log`. A restored terminal that is
empty (`words: {}`) while an agent runs in it means no report arrived. The
feature needs `hc` 0.1.23 or newer on every machine, because older cores
ignore OSC 7577. A terminal also needs the `OSC7577_TOKEN` its shell receives
when the core creates or recovers it, so a terminal that an older core created
stays unable to register until a 0.1.23 core next recovers it (or it is
recreated); `agent-exec` then starts no reporter.
