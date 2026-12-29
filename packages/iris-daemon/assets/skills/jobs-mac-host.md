---
name: jobs-mac-host
description: Operating guide for the jobs Mac mini — LaunchAgents, tooling, and macOS quirks.
version: 2.0.0
platforms: [macos]
---

# jobs (Mac mini M2) host guide

## When to Use

Any task touching this machine's services, background jobs, file access to TCC-protected folders, or an unexplained hang/timeout.

Ground rule: reads are fine. Ask Jerred (or use the matching approval-gated CLI) before mutating files, LaunchAgents, processes, or system config.

## Services (LaunchAgents in `~/Library/LaunchAgents`)

| Label                                  | What                                                                                                 | Notes                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `com.jerred.iris`                      | Signed `IrisDaemon.app` (Web/API `:8443`, KVM proxy `:8444`, Photon iMessage bridge, ApprovalBroker) | KeepAlive. Logs: `~/.iris/run/iris-daemon.{out,err}.log`. Exposed on the tailnet via Tailscale Serve (`https://jobs.tailnet-1a49.ts.net/` and `:8443`). |
| `com.jerred.iris-heartbeat`            | Scheduled proactive heartbeat trigger (`iris-heartbeat`)                                             | Runs every 30 min, 08:30–22:00 PT. Logs: `~/.iris/run/iris-heartbeat.{out,err}.log`.                                                                    |
| `com.jerred.iris-vault` (LaunchDaemon) | Root-owned zero-knowledge credential & Passkey vault (`:8445`)                                       | Runs as root; sandboxed Iris talks only through `iris-vault` -> broker -> Passkey approval.                                                             |
| `com.jerred.herdr-core`                | Fish ensure script                                                                                   | Log: `~/Library/Logs/herdr-core-ensure.log`.                                                                                                            |
| `com.jerred.dark-notify`               | `dark-notify` runs `~/bin/sync-theme.sh` on appearance change                                        | KeepAlive.                                                                                                                                              |
| `com.jerred.chatgpt`                   | Opens `ChatGPT.app` in the background if not running                                                 | Exit status 1 in `launchctl list` is normal (`pgrep` miss).                                                                                             |

Check status with `launchctl list | grep -E 'jerred|iris'`. Inspect a job with `plutil -p <plist>`.

## Tooling

- Homebrew in `/opt/homebrew`, with GNU `coreutils`, `findutils`, `gnu-sed`, `grep`, `gnu-tar`, `gnu-which`, `gawk`, and bash 5 ahead of BSD tools in Iris's `PATH`.
- Modern runtimes: `uv` + Python 3.14, `bun` 1.4+, `go`, `rustc`/`cargo`, `node`, `mise`, `duckdb`, `rg`, `fd`, `jq`, `yq`, `xh`, `typst`, `pandoc`, `poppler`, `ffmpeg`, `lightpanda`, `toolkit`.
- Repos live in `~/git` (`6035-workspace`, `monorepo`).

## Quirks / pitfalls

- **TCC-protected folders (`~/Downloads`, `~/Documents`, `~/Desktop`) can hang instead of erroring** when macOS is waiting on a privacy prompt. Wrap the first probe: `timeout 10 ls ~/Documents; echo $?`. Exit `124` means a macOS permission dialog is waiting on the display (Iris Web surfaces a banner + floating Jobs Desktop PiP window so Jerred can click Allow).
- Protected Apple DB reads (`Messages`, `Mail`, `Calendar`, `Contacts`) run outside Seatbelt through signed `~/.iris/app/AppleData.app` (`com.jerred.iris.apple-data`, Developer ID signed), which holds Full Disk Access. Never ask to grant FDA to `/usr/bin/python3`.
- No passwordless `sudo`. Root-owned paths like `/Library/Tailscale` and `/var/lib/iris-vault` are off-limits; use the matching CLIs.
- FileVault is on. After a reboot the machine stays offline until Jerred logs in via NanoKVM (`kvm-jobs` on the tailnet).
- Commands that never exit (e.g. `tailscale serve` without `--bg`) need `detached: true` or a timeout.

## Data locations

- Obsidian vaults: `~/Documents/Main Vault`, `~/Documents/Pinterest` (read freely; writes go through `iris-obsidian`).
- Monarch finance CSVs: fetch with `monarch download --out ~/.iris/workspace/monarch` (or fallback `~/Downloads/Transactions_*.csv`, `Balances_*.csv`).
