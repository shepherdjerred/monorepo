# dotfiles

Chezmoi source tree for dotfiles, shell configuration, macOS defaults, and
machine bootstrap (`install.sh`, `install_macos.sh`), plus a small Bun scripts
package (`bun run test` covers `scripts/`). Preview and apply intentional source
changes to exact live targets, then verify a clean targeted diff. See the
[chezmoi constraints](AGENTS.md#chezmoi) in [AGENTS.md](AGENTS.md).

For macOS open-file exhaustion, follow [How to persist higher file limits](macos-file-limits/README.md).

The Windows PC uses a separate source, [dotfiles-windows](../dotfiles-windows/).

## Update command

`~/bin/update.ts` runs `chezmoi update --init` before package maintenance.
This pulls the source, regenerates the chezmoi config using the recorded machine
profile, and applies once. Local file conflicts still prompt for a decision;
the command does not force-overwrite changes. A failed apply stops maintenance.

The macOS LaunchAgent hook validates each installed plist and checks its exact
`gui/<uid>/<label>` service before reloading it, waiting for `bootout` teardown
to finish before calling `bootstrap`. The caller's launchd session can differ
from that GUI domain, especially over SSH. The GUI login must exist before the
hook can load its agents.

## Anthropic API access in Fish

On the workstation, run `with-anthropic <command> [args...]` for an external
tool that needs the Anthropic API key. 1Password resolves the workstation
credential for that command. Coding-agent wrappers still use subscription
logins.

## Agent wrappers

`~/.local/share/agent-bin` holds one POSIX `sh` wrapper per coding-agent CLI:
`claude`, `codex`, `agy`, `cursor-agent` and its `agent` alias, `grok`, `kimi`,
and `muse`. fish, zsh (`.zshenv` and `.zlogin`), and bash (`.bash_env`) move
the directory to the front of `PATH`, so typed commands, scripts, Herdr panes
and Brim all run the same wrapper. Brim finds wrappers by that fixed path
rather than `PATH`.

Each wrapper execs `agent-exec`, which:

- removes direct provider API keys and the homelab service tokens, so agents
  always use their subscription logins;
- sets the plain-output agent gitconfig (`~/.config/agent/gitconfig`, sharing
  the normal `~/.config/gh` login), exports `AGENT_CLI`, `AI_AGENT`, and a
  per-launch `AGENT_LAUNCH_ID` UUID, and sets no-op editors and pagers;
- adds the agent's approval and sandbox bypass flags, unless `AGENT_SAFE=1`;
- runs the next binary of that name on `PATH` after the wrapper directory,
  passing every argument through, so `codex resume` and `claude --resume`
  work unchanged.

`AGENT_SAFE=1` also overrides persisted bypass settings: Antigravity uses
request-review and the terminal sandbox, Claude and Grok use their explicitly
selected permission mode or default to asking, and Codex uses on-request
approvals with a read-only sandbox. Conflicting bypass arguments are rejected.
Cursor's persistent unrestricted approval mode has no verified session-only
override, so safe launches refuse to start instead of silently bypassing review.

| Wrapper                 | Bypass flags                     |
| ----------------------- | -------------------------------- |
| `claude`, `agy`         | `--dangerously-skip-permissions` |
| `codex`                 | none; `~/.codex/config.toml`     |
| `cursor-agent`, `agent` | `--yolo --sandbox disabled`      |
| `grok`                  | `--always-approve`               |
| `kimi`                  | `--auto`                         |
| `muse`                  | `--yolo --disable-sandbox`       |

`codex` and `muse` also pass the `tui.theme` (`catppuccin-latte` or
`catppuccin-mocha`) for the current macOS appearance on interactive launches
(see below).

### Shared coding-agent preferences

Durable per-agent preferences (vim mode, system-synced/Catppuccin themes,
memory and telemetry opt-outs, and bypass defaults) live in
[`agent-policy/agent-preferences.json`](agent-policy/agent-preferences.json)
and are applied through byte-preserving chezmoi `modify_` scripts across
macOS/Linux (`.chezmoitemplates/modify-{json,toml}.py.tmpl`) and Windows
(`../dotfiles-windows/.chezmoitemplates/modify-{json,toml}.ps1.tmpl`). Runtime
keys (`model`, `effortLevel`, `trustedWorkspaces`, caches) remain untouched.

### Coding-agent status lines

New CLI sessions pick up the footer settings after a dotfiles update.
The values come from the active session, so changes made with `/model` or
`/effort` appear as the provider updates its footer.

- Claude Code, Antigravity CLI, and Grok Build share a footer formatter. It
  displays the reported model, effort, and context used, and shows estimated
  USD cost once the provider reports a positive estimate. Grok measures cost
  from the start of the current process, including when resuming a session.
- Cursor Agent uses the Grok formatter when its executable is the unified
  Grok binary. The standalone Windows Cursor CLI uses its native footer,
  including the approval indicators it supplies.
- The Codex footer shows model, reasoning effort, and context used. Estimated
  thread cost appears when Enterprise billing data is available.
- Kimi Code uses its native model, thinking effort, and context indicators.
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
ambiguous, Usage leaves that data unavailable. The bottom bar still shows
the accounts Brim monitors.

## New worktree dialog

The Herdr `my-worktree` mod's New dialog takes the agent's first message
instead of a branch name. Pick the agent (Brim's ranking) and, for agents that
take them, a mode, model and effort: click a chip, or step it with ⌥M, ⌥O and
⌥E. Model lists come from each CLI's own catalog and are cached; choices are
remembered per agent. Plan modes run with `AGENT_SAFE=1`, so the wrapper adds
no bypass flag that would contradict them.

For Codex, select **Mode → Plan**. Herdr opens Codex without a prompt,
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
worker names a branch and title with one OpenAI Responses call (`naming.js`,
the personal key read with `op read`). It allocates the checkout on the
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

Every run appends one line to `~/.local/state/herdr-worktree/events.jsonl`
(no message text) and to the unified log; a failure also posts a macOS
notification. `~/bin/herdr-new-worktree --status` prints the last runs and
exits non-zero when the latest failed:

```bash
/usr/bin/log show --last 1d --style compact --predicate 'eventMessage CONTAINS "herdr-worktree"'
```

On Windows, the dialog lists Herdr’s installed agents in shared Brim quota
order when readings are available. The worker starts the agent through its
PowerShell profile wrapper and uses `agent-safe` for plan modes. The dialog starts `bun
~/bin/herdr-new-worktree.ts --request-env` with `Start-Process`, passing the
request in `HERDR_WORKTREE_REQUEST`. A failure there posts a Windows toast and
writes no unified log. [`../dotfiles-windows`](../dotfiles-windows/README.md)
links the script into `~/bin`.

## Agent menus and alerts

Right-click an agent in the Agents sidebar to rename its tab or space, rename
a parked agent, or close the named target. The menu scrolls and follows the
selection when you use the arrow keys or Home and End. Close actions from
this sidebar ask for confirmation and identify the selected target.
For Codex sessions on a macOS agent host, the same menu offers
**Restart Codex session**. When the agent is working, choose **Wait until
idle** or confirm **Interrupt and restart** for its current turn.

The personal layout's toast shows the agent and host and opens the session
when clicked. Herdr Desktop still decides when to notify you. **Settings →
Alerts** plays the completion and needs-attention sounds. Their MP3 paths
are set separately in `~/.config/herdr-app/settings.json` under `sounds.done`
and `sounds.blocked`, relative to the app's config directory.

## Session takeover

The Herdr `my-takeover` dialog hands a stalled or quota-exhausted coding-agent
session to another Brim-ranked provider in the same space, or migrates the
session to another Herdr machine. Open it from the global keybind (`cmd-shift-o`
on macOS, `ctrl-alt-o` on Windows), the takeover button on an agent row in
`my-agents` (always shown when a provider is at its limit, and on hover
otherwise), or **Take over…** / **Move to machine…** in a pane, tab, space, or
agent context menu (`my-menu`).

On the same machine, the dialog excludes the current terminal's provider from
the top choices. Choosing another target machine via **Move to machine…** or the
`Machine` pill (`⌥D` on macOS, `Alt+D` on Windows) switches the dialog to
cross-machine migration: it keeps the current provider selectable (and
pre-selects it when under quota), runs a live git preflight on the source
checkout to block dirty or unpushed work, and offers the same ⌥M / ⌥O / ⌥E
mode, model, and effort controls as `my-worktree` plus an optional handoff note.
Enter closes the dialog immediately and starts `~/bin/herdr-takeover` detached:

1. It runs `brim takeover --prepare --json --terminal <addr>` (locally or on the
   source machine via `hc exec --on <machine>`) to extract the structured
   transcript and write a handoff bundle before changing any Herdr UI state. On
   Windows spaces (`profile` launcher), it falls back to `hc read --lines 200`
   and writes a local handoff markdown file. If preparation fails, the source
   tab or pane stays untouched.
2. On the same machine, a single-pane tab opens the replacement tab (`tab.new`),
   moves it into the original tab's index (`tab.move`), and only then closes the
   old tab (`tab.close`), so a single-tab space never closes; a split tab splits
   beside the stalled pane (`pane.split`, passing the handoff prompt in `argv`)
   and closes only the stalled pane (`pane.close`). Across machines, the worker
   verifies a clean, pushed git checkout, fetches the branch from `origin` into
   a checkout or worktree on the target machine (or verifies a matching folder
   for non-git sessions), transfers the handoff bundle, opens the target space
   and agent, and closes the source pane, tab, or single-tab space once live.
   For Kimi, it waits for `idle` and sends the prompt via `hc send`.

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

## Codex appearance changes

macOS switches between light and dark at local sunrise and sunset. Herdr and
the terminals recolor, but a running Codex TUI keeps the theme it launched with
([openai/codex#45163](https://github.com/openai/codex/issues/45163)) and becomes
unreadable. Until Codex follows the appearance itself, each local Codex terminal
is restarted into the same conversation with the matching theme.

The theme comes from the `codex` wrapper in `~/.local/share/agent-bin`: on
macOS every launch appends `-c tui.theme="catppuccin-latte"` or
`"catppuccin-mocha"` for the current `AppleInterfaceStyle`. The
`tui.theme = "catppuccin-latte"` in `~/.codex/config.toml` is only the default
elsewhere, and `tui.resume_cwd = "session"` is set there statically. Nothing
writes the Codex config or uses the Codex daemon socket, so this works with
the `--no-daemon` clients that Herdr requires.

The `dark-notify` LaunchAgent calls `sync-theme.sh`, which starts an independent
`restart-codex-panes --on-change` worker. Each event reconciles the actual
launch theme of managed Codex terminals on that Mac. Working turns, blocked
prompts, and drafts wait up to one hour for a safely idle composer. Another
appearance event or an ordinary theme sync rechecks remaining mismatches.

After installing the managed configuration, open `/hooks` in Codex and
trust the two exact Herdr identity hooks, then reopen the session. The
`SessionStart` hook binds the current thread and saved transcript to the
terminal's Codex process after the first prompt. `UserPromptSubmit` updates
the transcript path when a new conversation first gets saved. Restart checks
the current thread using Codex's configured `session-id` footer, verifies the
transcript, and resumes the same thread in the same terminal. Because the
replacement may defer its start hook until the next prompt, a matching live
footer confirms the resume and carries the process binding forward. Restart
requires a managed `codex` wrapper running inside a macOS fish,
zsh, or Bash terminal. The Windows core currently reports the root shell as
the foreground process, so this action is available on macOS.

Check the result with `~/bin/restart-codex-panes --status`. It is read-only and
prints the last run, the recorded appearance against the current one, and the
theme each live local Codex terminal was launched with (`config default` when it
has no override) against the expected theme. It exits non-zero on any mismatch
or when the last run failed. Every worker run, including one that throws,
appends one JSON line (`ts`, `host`, `trigger`, `previous`, `mode`, `theme`,
`ok`, `error`, `panes`, `counts`) to
`~/.local/state/codex-theme-restart/events.jsonl`, which keeps the last 500
runs. Each run summary and each failed or skipped terminal is also mirrored to
the macOS unified log:

```bash
/usr/bin/log show --last 1d --style compact --predicate 'eventMessage CONTAINS "codex-theme-restart"'
```

Preview eligible terminals with `~/bin/restart-codex-panes --dry-run` or verify
the hook and saved transcript with `~/bin/restart-codex-panes --probe-identities`.
Both commands are read-only. Use **Restart Codex session** in the Agents
context menu to select a client. Working sessions offer a queued restart or a
confirmed interruption of the current turn. For CLI use, `--terminal t7`
targets a single local address and `--wait` queues that conversation. Use
`--status` or `events.jsonl` to check the result of a queued restart.

Restarts preserve the exact conversation, directory, and supported launch
options, including `--no-daemon` and bypass flags. The worker types
`codex resume <uuid> ...` into the terminal's interactive shell after Codex
exits, so `codex` resolves to the wrapper and picks the current theme. Any
launch-time `-c tui.theme=...` override is dropped so it cannot pin the stale
theme. A relaunch whose process does not carry the expected theme is reported
as failed after the conversation is restored. When a client offers "Run in
background" on exit, the worker chooses it so a running task keeps running. If a
working conversation needs continuation after restart, it receives at most one
prompt across all views. Idle terminals receive no continuation prompt.
Terminals with composer drafts, dialogs, or uncertain input state stay running.
Live subprocess state is not restored. When a restarted client offers to resume
a paused goal, the worker selects "Leave paused" so the restart preserves the
goal's state. Empty conversations without saved history also stay running:
their UUIDs cannot yet be resumed after a client exit. The worker checks the
current local Codex `state_5.sqlite` catalog read-only before stopping a client.

Neither `hc` nor Codex reports the current conversation, and launch arguments go
stale after `/new` or `/resume`. The worker therefore reads a fresh native
`/status` card before stopping each client and again after resuming it, and
verifies the full conversation UUID. Unidentified terminals stay running and are
reported as skipped. Changed targets, unsupported launch options (including any
argument that cannot be shell-quoted safely), failed exits, and blocked startups
are reported without force-killing or blindly retrying continuation prompts.
Failed or skipped terminals require inspection and an explicit manual retry;
duplicate appearance events do not replay partial restarts.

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
wrapper, so bypass flags, the Codex theme, and credential scrubbing apply as
for a normal launch. The reporter exits when the agent does, and does nothing
for one-shot launches (`-p`, `codex exec`), kimi, or Windows, where hc cannot
resume.

The conversation comes from the identity hooks for Claude Code and Cursor
(matched on `AGENT_LAUNCH_ID`). Codex uses its hook record when the live
`~/.codex/config.toml` runs `toolkit agent identity-hook codex`, and its
`state_5.sqlite` thread table otherwise. Antigravity (`history.jsonl`), Grok
(`~/.grok/sessions`, root sessions only), and Muse (`session-index.db`) have no
hook, and two agents can share a working directory, so "the newest conversation
here" could be the other agent's. They claim a conversation only when it is the
single one created since this agent started, or when the launch line named it
(`--resume <id>`, `resume <id>`). With two candidates the reporter sends nothing
and the last record stands, so a terminal never reopens another agent's chat; a
second agent started in the same directory within seconds of the first, or a
`/new` inside one, is the case that goes unreported.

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
