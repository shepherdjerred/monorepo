# dotfiles-windows

The chezmoi source for Jerred's Windows PC: shell setup, a few config files,
the installed-software record, and Windows settings. It is separate from
[`../dotfiles`](../dotfiles/), which serves macOS and Linux (including WSL),
so neither side carries the other's templates.

## Bootstrap

Clone the monorepo to `~/Git/monorepo`, then from PowerShell:

```powershell
~/Git/monorepo/packages/dotfiles-windows/install.ps1
```

It installs Git, PowerShell 7, chezmoi, MSYS2 and noctty with winget, installs
fish into MSYS2, turns on Developer Mode and Win32 long paths
(`LongPathsEnabled = 1`), clears Windows OpenSSH's `EnforceRedirectionTrust`
IFEO flag (`MitigationOptions` byte 18 bit `0x10` on `sshd.exe`) so Bun's
isolated-linker symlinks do not fail with Win32 Error 448
(`ERROR_UNTRUSTED_MOUNT_POINT`) over SSH, applies this source, installs the
Fisher plugins, and installs the Ubuntu WSL distro. Re-running it is safe.
`run_after_reconcile-sshd-redirection-guard.ps1.tmpl` checks that registry flag
on every `chezmoi apply` (clearing it automatically when elevated or warning
without a UAC prompt if a Windows Update restores it).

## Agent skills

`run_onchange_before_sync-agent-skills.ps1.tmpl` syncs the entire canonical
personal skills catalog from
[`../dotfiles/dot_agents/skills`](../dotfiles/dot_agents/skills) as real files
into `~/.agents/skills` before adapter symlinks are created, hashing every file
in the template so any edit in `../dotfiles` re-runs on `chezmoi apply` without
duplicating files in Git. Relative adapter symlinks expose the same skills to
Claude (`~/.claude/skills -> ../.agents/skills`) and Gemini
(`~/.gemini/config/skills -> ../../.agents/skills`,
`~/.gemini/GEMINI.md -> ../AGENTS.md`), while Codex reads `~/.agents/skills`
directly. The shared `AGENTS.md` Browser Support policy (Baseline Widely
Available only by default) applies here too.

## Shell

fish comes from MSYS2. Two settings make it behave like a native shell:

- `db_home: windows` in `C:\msys64\etc\nsswitch.conf` makes the MSYS2 home
  `C:\Users\Jerred`, so fish reads the chezmoi-managed `~/.config/fish`.
- The user environment variable `MSYS2_PATH_TYPE=inherit` passes the Windows
  `PATH` into fish, so native tools such as `claude`, `codex` and `op` resolve.

`~/.local/bin/fish.cmd` puts `fish` on the Windows `PATH`, so it starts from
PowerShell, cmd and other programs that search `PATH`. Windows Terminal's
default profile is fish, the user `SHELL` variable points at `fish.exe`, and
`COMSPEC` stays `cmd.exe`. Herdr uses PowerShell 7 for new terminals and
recovery. Its `shell` setting is in `%APPDATA%\herdr-core\config.toml`.

Herdr places a space by its terminal's Windows process folder, which PowerShell
does not change on `cd`. The profile copies each new location to the process
folder so worktrees nest under the main checkout. A `cd` inside a fish started
from PowerShell is not seen, because Herdr still reads the outer `pwsh`.

The interactive prompt matches the Mac. Winget installs Starship, Atuin,
Carapace, eza, bat, fd, vivid, Neovim, btop, gping, ov, and fzf (see
`packages.yaml`). `config.fish` starts Starship, Atuin, and Carapace, and
abbreviates `ls`, `grep`, `cat`, `vim`, `less`, `ping`, `top`, `htop`, and
`gs` the same way, without `sudo` and without a `finder` abbreviation.
`conf.d/01-theme.fish` reads
`AppsUseLightTheme` and applies the Catppuccin latte or mocha strings from the
Mac `sync-theme` script to Starship, Atuin, btop, ov, and the fish color
variables. `run_onchange_sync-shell-config.ps1.tmpl` copies those config files
from [`../dotfiles`](../dotfiles/); chezmoi does not manage the copies, because
the theme script rewrites them. That script also sets Starship
`command_timeout` to 2000ms when the copied config omits it, because the
500ms default hides git status in this repo on Windows. `EDITOR` stays
Sublime. Atuin logs in as `sjerred` and syncs with `https://api.atuin.sh/`.

`run_after_sync-winget-shims.ps1.tmpl` ensures `~/.local/bin` precedes
`%LOCALAPPDATA%\Microsoft\WinGet\Links` in the user `PATH` and mirrors the real
non-reparse binaries of portable WinGet CLIs (`chezmoi.exe`, `claude.exe`,
`codex.exe`, `bun.exe`, `agy.exe`, and `talosctl.exe`) from
`%LOCALAPPDATA%\Microsoft\WinGet\Packages\*` into `~/.local/bin` on every apply
(idempotent, only copying via an atomic swap when the SHA-256 changes). That
avoids WinGet's 0-byte NTFS symlink failing with `No application is associated`
when invoked from non-interactive `hc exec -- pwsh -NoProfile -Command '...'`
sessions. It also mirrors Codex's matching `codex-code-mode-host.exe` beside
`codex.exe`, where Codex looks for its command runner, and maintains a 0-byte
NTFS hardlink from `~/.local/share/toolkit/shims/turbo.exe` to
`~/.local/bin/toolkit.exe` with User-scope `TURBO_BINARY_PATH` so `bunx turbo`
and `bun run verify` resolve homelab `ci-cache` credentials through Windows
DPAPI across PowerShell, `pwsh -NoProfile`, Fish, and Git Bash.

noctty and VS Code open fish by default. The fish credential exports
are a copy of the shared fish config; update both when they change.

## Agent wrappers

The PowerShell 7 profile's `Invoke-AgentCli` is the Windows counterpart of the
macOS `agent-exec` wrappers. Herdr uses PowerShell 7 for new terminals and
recovery. Windows Terminal, noctty, and the editors keep their fish defaults.
Each of `claude`, `codex`, `agy`, `grok` and `muse` becomes
a wrapper when it is installed. The wrapper removes provider API keys and
homelab tokens, adds the agent's approval and sandbox bypass flags (none with
`AGENT_SAFE=1`), and points the editor at Git's `true.exe` with `cat` as the
pager. `codex` also gets `--no-daemon` and selects syntax colors from the
terminal at startup. New sessions default to GPT-6.2 Sol with medium reasoning
and extra-high reasoning in Plan mode. Windows Codex can retain its launch
colors after an appearance change. Muse selects Catppuccin on interactive launch and its saved theme
is synchronized when fish starts. Agent wrappers and persistent user settings
disable memory and telemetry where supported; Muse contributor mode remains on.
`AGENT_SAFE=1` selects request-review and the terminal sandbox for Antigravity,
keeps a selected Claude or Grok permission mode (defaulting to asking), and
uses on-request approvals and a read-only sandbox for Codex. Conflicting bypass
arguments are rejected. Muse drops wrapper bypass flags.
`agent` is left alone because on this PC it is Grok's.
`agent-safe <agent> [args]` runs one agent with `AGENT_SAFE=1`, because
Herdr's argv cannot set a variable; the new-worktree dialog uses it for plan
modes. fish
defines the same wrappers with `__agent_exec`; change both together. The
agent git and `gh` identity used on the Macs is not set up here.

In a kept Herdr terminal, supported interactive PowerShell wrappers start
`toolkit agent resume-report` in the same console. A registered conversation
reopens through the profile with `AGENT_SAFE=1` preserved when it was set
at launch. The existing process must finish and be relaunched through the
profile before it can register. Claude's SessionStart identity hook records
the conversation locally for Toolkit's resume reporter. Check `resume.words`
in `%LOCALAPPDATA%\herdr-core\default\terminals.json` and the reporter log in
`~/.local/state/agent-resume/<terminal>.log`.

## Software record and `update`

`.chezmoidata/packages.yaml` is the Windows counterpart of the Brewfile.
Non-game `winget` and `msstore` entries are installed by
`run_onchange_install-packages.ps1.tmpl` whenever the file changes.
`winget_games`, `msstore_games`, and `manual` entries are kept as a record only
so automated install and upgrade never touch games, launchers, or anti-cheat.
`upgrade_exclude` lists heavy or colliding packages skipped during automatic
upgrades unless `--all` is passed.

Run `update` from PowerShell, fish, or cmd (`~/.local/bin/update.cmd` and
`~/.local/bin/update` invoke
[`../dotfiles/bin/executable_update_windows.ts`](../dotfiles/bin/executable_update_windows.ts)
directly via `~/.local/bin/bun.exe`) to keep this PC up to date:

1. Runs `chezmoi update --init` (fail-fast).
2. Queries `winget upgrade --source winget`, upgrades managed non-game IDs
   from `packages.yaml` (minus `upgrade_exclude`), and refreshes `~/.local/bin`
   shims if a portable CLI upgraded. When run non-elevated, upgrades user-scope
   packages only and lists any pending machine-scope packages (run `update` in
   an Administrator terminal or pass `--include-machine` to upgrade those too).
3. In parallel, runs `mise upgrade`, MSYS2 `pacman -Syu` followed by `fisher
   update` and `fish_update_completions`, direct updaters for non-winget agent
   CLIs (`grok update`), conditional Neovim Lazy sync,
   and `bun run install:local` in `packages/toolkit`.
4. Prints a read-only drift summary of any untracked non-game, non-runtime
   `winget` packages not yet in `packages.yaml`.

Flags: `--dry-run`, `--all`, `--include-machine`, `--wsl` (also runs
`~/bin/update.ts` inside `Ubuntu-24.04`), `--skip-chezmoi`, `--skip-winget`,
`--skip-toolkit`, `--source <dir>`.

## Steam Deck streaming

Steam Remote Play captures an HDR desktop poorly, and the stream looks
washed out on the Deck. The `SteamStreamHdr` logon task
(`run_onchange_steam-stream-hdr-task.ps1.tmpl`) runs
`~/.local/bin/steam-stream-hdr.ps1`, which follows Steam's
`logs/streaming_log.txt`. On `Streaming started to` it turns Windows HDR off.
On `Encoding complete`, or a Steam restart, it turns HDR back on for exactly
the displays it turned off. It records those displays in
`%LOCALAPPDATA%\steam-stream-hdr\hdr-off-displays.json` before changing them,
so a crash or reboot mid-stream still restores them. Its trace is
`watcher.log` beside that file.

Games cannot output HDR while Windows HDR is off, so a game launched during
a stream renders SDR. Its own HDR setting is left alone and applies again
once Windows HDR is back on.

`~/.local/bin/hdr.ps1` is the HDR control it uses, through the Windows 11 24H2
DisplayConfig HDR API: `hdr.ps1` prints each display's HDR state, and
`hdr.ps1 off` and `hdr.ps1 on` set it by hand.

Steam streams the Windows lock screen, so a locked PC is unlocked from the
Deck: press Steam + X for the keyboard and type the PIN.

## Herdr app

`~/.config/herdr-app` carries the same customizations as the Macs: the `mine`
layout, `programs.json`, the Catppuccin themes, and the `my-*` mods. Select the
layout once with
`herdr-app do layout.switch '{"name":"mine"}'`. `settings.json` and `keys.json`
are Windows-specific. The key bindings use Ctrl and Alt in place of Cmd, and
add `ctrl-alt-x` to toggle exhausted agents, `ctrl-alt-o` to take over the
focused agent session, and `ctrl-alt-left` and
`ctrl-alt-right` for tab history.

`run_onchange_after_sync-herdr-app.ps1.tmpl` copies the shared layout,
`programs.json`, themes, mods, and alert sounds as real files from
[`../dotfiles/private_dot_config/herdr-app`](../dotfiles/private_dot_config/herdr-app)
on `chezmoi apply` (not symlinks, because Herdr on Windows loads a mod's script
through a symlinked folder but not its SVG icons). Edit the canonical files in
`packages/dotfiles/private_dot_config/herdr-app` only; no manual duplication in
`packages/dotfiles-windows` is needed, and
`packages/dotfiles/scripts/herdr-windows-copy.test.ts` fails if duplicated
copies are re-introduced. The sync preserves files owned by the app and files
specific to this computer, including the `gpui-kit.d.ts` and `jsconfig.json`
editor files generated by `herdr-app check`. Alert preferences stay in the
Windows `settings.json`.

The `my-worktree` dialog's New worktree and `my-takeover` dialog (both
same-machine provider takeover and cross-machine session migration via
**Move to machine…** or the `Alt+D` `Machine` pill, guarded by a clean, pushed
`origin` git preflight) run the shared workers `~/bin/herdr-new-worktree.ts`
and `~/bin/herdr-takeover.ts`, symlinks into `../dotfiles/bin/` that need `bun`
on PATH.
The first naming call asks 1Password to approve reading the OpenAI key; a
failure posts a Windows toast. See
[New worktree dialog](../dotfiles/README.md#new-worktree-dialog) and
[Session takeover](../dotfiles/README.md#session-takeover).

The `HerdrWorktreePool` task seeds the monorepo's three staged checkouts at
logon and enables `core.longpaths` in the monorepo's local Git config so
agents can stage files from long branch paths. New worktree requests queue
a background refill with the same task. Results go to
`~/.local/state/herdr-worktree/pool.log`. Run
`bun ~/bin/herdr-worktree-pool.ts --seed` to fill the pool manually.

## Herdr core daemon

On Windows, `herdr-core` disables OSC 7577 program auto-resume whenever the
daemon runs elevated (`OSC 7577 resume disabled: core must run as an unelevated
user`). When a remote peer reconnects over Windows OpenSSH (`sshd.exe`) before
a desktop core is running, `herdr-core.exe connect` spawns `herdr-core.exe
serve` and its terminal holder elevated in Session 0. That elevated core sets
its named pipe to High Integrity (`NO_READ_UP | NO_WRITE_UP`), blocking
unelevated desktop clients (`herdr-app`, `hc`) and leaving every terminal
without `OSC7577_TOKEN` or interactive desktop access.

The `HerdrCoreEnsure` task (`run_onchange_after_herdr-core-ensure-task.ps1.tmpl`)
runs `~/.local/bin/herdr-core-ensure.ps1` through `run-hidden-powershell.wsf`
at logon and every minute with an explicit `LogonType: Interactive` and
`RunLevel: Limited` principal:

- If no core is running (`hc server status` reports `os error 2` and no default
  pipe exists), it starts `herdr-core` unelevated in the interactive desktop
  session (`hc server start --json`).
- If an unelevated core is running in the wrong session (for example Session 0),
  it runs `hc server restart --fresh --json` to move the core into the desktop
  session without ending running terminals, and stops any idle unelevated
  wrong-session holder after confirming it has zero child processes.
- If an elevated core or elevated/live wrong-session holder is running, an
  unelevated task cannot RPC-restart or terminate it (and never kills live
  terminals). It logs once to `~/.local/state/herdr-core-ensure/ensure.log` and
  posts a one-time Windows toast keyed on the core or holder instance.

When everything is healthy in the interactive desktop session, the script exits
quietly and writes nothing to the log. To replace an elevated core once it is
safe to end its terminals, run from an Administrator terminal (and reopen
`herdr-app` unelevated):

```powershell
hc server stop
Start-ScheduledTask HerdrCoreEnsure
```

Inspect or remove the task with `Get-ScheduledTask HerdrCoreEnsure` and
`Unregister-ScheduledTask HerdrCoreEnsure`.

## Changing a managed file

Edit the source here, then preview and apply only that target:

```powershell
chezmoi diff ~/.config/fish/config.fish
chezmoi apply ~/.config/fish/config.fish
```

When an app rewrites its own settings file, bring the change back with
`chezmoi re-add <target>`.

## PinchTab

`run_onchange_install-pinchtab.ps1.tmpl` installs PinchTab `0.15.2` into
`~/.local/bin`, Chrome for Testing `158.0.8127.107` under
`%LOCALAPPDATA%\pinchtab`, and the same two unpacked extensions as the Mac
daemon: uBlock Origin Lite (Cookie Notices ruleset, complete mode) and
AntiCaptcha. The `PinchTab` logon task uses `pythonw.exe` and
`~/.local/bin/pinchtab-server.pyw` to run `pinchtab server` without opening
a terminal. The launcher returns the server's exit code to Task Scheduler
for automatic restarts. Stopping the task also stops its bridge and browser.
Config stays at `%APPDATA%\pinchtab\config.json`. Remove it with
`Unregister-ScheduledTask PinchTab`.

The AntiCaptcha key is read with the real WinGet `op.exe`. An SSH session
cannot reach the 1Password desktop app, so the installer then starts a
one-shot interactive task, `PinchTabAntiCaptchaKey`, in the logged-on
session. That task removes itself when it finishes. The key is passed only
through that process environment into the plugin config.
For unattended provisioning, `PINCHTAB_ANTI_CAPTCHA_STDIN=1` makes the
installer read the key from standard input instead of the desktop app.

## Riot Client auto-close

Riot removed the option to close the Riot Client window when a game starts.
`~/.local/bin/riot-autoclose.ps1` restores it: while League or VALORANT is
running, and for 30 seconds after, it closes the `Riot Client` UI window. It
never touches `RiotClientServices`, Vanguard or the game.
`run_onchange_riot-autoclose-task.ps1.tmpl` registers it as the logon task
`RiotClientAutoClose`; remove it with
`Unregister-ScheduledTask RiotClientAutoClose`.

Both `RiotClientAutoClose` and `SteamStreamHdr` use
`~/.local/bin/run-hidden-powershell.wsf` to hide the console and report
PowerShell's exit code to Task Scheduler. They start at sign-in and check
every minute for an exited watcher. To pause a watcher, disable its task
before stopping it.

## Toolkit binary

Build the native `toolkit.exe` binary from the checkout and apply the AWS
config:

```powershell
cd ~/Git/monorepo/packages/toolkit
bun run install:local
chezmoi apply ~/.aws/config
```

`toolkit.exe` installs into `~/.local/bin` and provides `toolkit forum`,
`toolkit tracker`, `toolkit llm proxy`, and credential brokering. Update it
before applying dotfiles that change the shims below, which call it.
`install:local` also restarts the `ToolkitAgentReporter` task, unless it is
disabled.

### LLM proxy shims

`~/.local/share/agent-bin` comes first on the user `PATH` and starts `claude`,
`codex`, `agy`, `grok`, `agent`, and `muse` through llm-proxy when
`toolkit llm proxy` is enabled. The `.cmd` files serve cmd.exe and
`pwsh -NoProfile`; the extensionless files serve Git Bash. The PowerShell
profile and fish launchers apply the proxy themselves and skip the shims.

A program that starts `claude.exe` directly, without a shell, does not search
for `.cmd` files and still bypasses the proxy. As with any batch shim, cmd.exe
treats an unquoted `&`, `|`, `<`, or `>` in an argument as an operator, so quote
prompts.

## Hermes Light

`install-hermes-light` (`~/.local/bin/install-hermes-light.cmd`, invoking
[`../dotfiles/bin/executable_install_hermes_light.ts`](../dotfiles/bin/executable_install_hermes_light.ts))
builds the remote-only `Hermes Light` thin client (`HERMES_DESKTOP_VARIANT=light`)
from the pinned `NousResearch/hermes-agent` release into
`%LOCALAPPDATA%\hermes-light-src`, verifies `install-stamp.json` has
`"payload": "light"`, installs it into `%LOCALAPPDATA%\Programs\Hermes Light`,
and updates the Start Menu shortcut (`Hermes Light.lnk`). Connection settings
stay in `%APPDATA%\Hermes\connection.json` and
`%LOCALAPPDATA%\Hermes\gateway-connections.json`, pointing at
`https://jobs.tailnet-1a49.ts.net`.

## CLI shims, Temporal profile, and Agent Reporter

`~/.local/bin` ships Windows shims so coding agents and shells match the
macOS/Linux toolchain documented in `AGENTS.md`:

- `cf.cmd`: runs pinned `cf@0.15.0` via `bun x`, allowing `--version`/`--help`
  unauthenticated and mapping `CF_API_TOKEN` to `CLOUDFLARE_API_TOKEN` only for
  that process.
- `git-bash.cmd`: invokes `C:\Program Files\Git\bin\bash.exe` explicitly so
  POSIX one-liners never fall into WSL's `C:\Windows\system32\bash.exe`.
- `python3.cmd`: resolves a real `python.exe` (preferring
  `%LOCALAPPDATA%\Programs\Python\Python*\python.exe`, then `where python`
  excluding `WindowsApps\python.exe`) so Microsoft Store's exit-49 stub never
  intercepts `python3`.
- `mmdc.cmd` and `~/.config/mermaid/puppeteer.json`: runs pinned
  `@mermaid-js/mermaid-cli@12.2.0` via `bun x` using the system Chrome install
  (`PUPPETEER_SKIP_DOWNLOAD=true`).

Additional native CLI tools (`chmln.sd` via winget; pinned `ast-grep`,
`temporal`, `mermaid-ascii`, and `jc` via `mise`) and the Temporal CLI profile
(`%APPDATA%\temporalio\temporal.toml` with `default`, `homelab`, and `beta`)
are provisioned alongside `gs` (`git-spice`) in PowerShell 7 and Fish. Agent
shells point `PAGER`/`GIT_PAGER` at real `cat.exe` executables rather than bare
`cat` so `chezmoi diff` works without `--no-pager`.

The `ToolkitAgentReporter` task
(`run_onchange_after_agent-reporter-task.ps1.tmpl`) runs
`~/.local/bin/agent-reporter.ps1` (`toolkit agent daemon run`) through
`run-hidden-powershell.wsf` at logon with a 1-minute watchdog and
`LogonType: Interactive` / `RunLevel: Limited`, writing logs to
`~/.local/state/agent-reporter/logs/daemon.log`. `HerdrWorktreePool` uses
`~/.local/bin/run-hidden-command.wsf` so failed seed runs preserve their exit
code in Task Scheduler.
