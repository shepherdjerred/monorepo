---
name: tsmc-ops-guide
description: Minecraft TSMC (mc / toolkit mc) and Discord (discord / toolkit discord) CLI operations, instant reads vs approval-gated live writes, and autonomous-heartbeat restrictions.
version: 1.0.0
platforms: [macos]
---

# TSMC & Discord Ops (`mc` / `discord`)

Invoke `mc` (or `toolkit mc`) and `discord` (or `toolkit discord`) by bare command name on `PATH` so they route through Iris's host broker outside Seatbelt. Credentials stay outside the sandbox — `--bridge-token`, `--rcon-password`, `discord serve`, and `--password-login` are denied by the broker.

## Minecraft Harness & Live TSMC (`mc` / `toolkit mc`)

### Commands

| Need                          | Command                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Live cluster status / journal | `mc live status [--json]`, `mc live journal [--since 1d]`                                                          |
| Inspect live server (read)    | `mc info --target live`, `mc players --target live`, `mc logs --target live -n 100`, `mc events --target live`     |
| Read region / list snapshots  | `mc region read --target live --world world <x1,y1,z1> <x2,y2,z2>`, `mc snapshot ls --target live`                 |
| Read console state            | `mc cmd --target live list`, `mc cmd --target live data get entity <player> Pos`                                   |
| Plugin files / logs (read)    | `mc files ls logs --target live`, `mc files get <path> --target live --out <file>`                                 |
| Live console command (gated)  | `mc cmd --target live --reason "<why>" "<command>"`                                                                |
| Live WorldEdit / undo (gated) | `mc we --target live --world world --pos1 ... --pos2 ... --reason "<why>" "//set ..."`, `mc we-undo --target live` |
| Undo a journaled live change  | `mc live undo <journal-id> --reason "<why>"`                                                                       |

### Instant vs. Approval-Gated

- **Executes immediately (no approval prompt):**
  - All read-only subcommands even with `--target live`: `info`, `worlds`, `players`, `blocks`, `entities`, `logs`, `events`, `watch`, `status`, `daemon status`, `sandbox ls`/`status`, `snapshot ls`/`list`/`get`, `region read`, `registry`, `files ls`/`get`/`rwf`, `evidence search`/`show`/`export`, `actor ls`/`observe`, `live status`, and `live journal`.
  - `cmd` with a console command the server only reads: `list`, `data get`, `time query`, `tps`, `co lookup`, `lp user <name> info`, and similar.
- **Pauses for Jerred's approval (pass `timeoutMs: 600000`, include `--reason "<why>"`):**
  - Any other console command, or a mutating command, with `--target live` (`cmd`, `console`, `rcon`, `we`, `we-undo`, `paste`, `restore`, `snapshot create`/`restore`, `actor`) and `mc live undo`.
  - **High risk:** world/admin mutations (`we`, `we-undo`, `paste`, `restore`, `live undo`, `snapshot restore`, or console commands starting with `stop`, `restart`, `op`, `deop`, `ban`, `pardon`, `whitelist`, `kill`, `clear`, `setblock`, `fill`, `summon`, `tp`, `gamemode`, `difficulty`, `gamerule`, `lp`, `luckperms`).
  - **Medium risk:** other live console/non-admin commands (e.g. `/crystals give ...`, `say ...`, `time set noon`).
  - Approving with **"Allow MC in Chat"** (`approve_chat`) unlocks live TSMC commands for the remainder of the active chat (`scopeKey: "mc:live"`).
- **Safety rules:** always supply `--reason`; use `minecraft:tp` instead of unqualified `tp` on TheStorm; never touch mc-router annotations, the world-restoration lease, or StatefulSet scaling.

- **Not available on this host:** sandboxes, `mc build`, `mc capture`, `mc client` and `mc playtest` need the monorepo checkout. Always pass `--target live`.
- **`--force` and `--record`** write over host files, so they pause for approval even on a read. Pick a new `--out` name instead.

## Discord (`discord` / `toolkit discord`)

### Commands

| Need                        | Command                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| Session daemon bootstrap    | `discord daemon status [--json]`, `discord daemon start [--ttl 4h]`                          |
| Identity, servers, channels | `discord whoami`, `discord guilds [--json]`, `discord channels <guildId> [--json]`           |
| Read / wait for messages    | `discord read <channelId> [-n 20] [--as bot\|user] [--json]`, `discord wait <channelId> ...` |
| Voice presence (read)       | `discord voice states <guildId> [--json]`                                                    |
| Send a message (gated)      | `discord send <channelId> <message...> [--as bot\|user]`                                     |
| Invoke a slash cmd (gated)  | `discord slash <channelId> <botId> <command> [args...]`                                      |
| Join / leave voice (gated)  | `discord voice join <channelId>`, `discord voice leave`                                      |
| Stop session daemon (gated) | `discord daemon stop`                                                                        |

### Instant vs. Approval-Gated

- **Executes immediately:** `whoami`, `guilds`, `channels`, `read`, `wait`, `voice states`, `daemon status`, `daemon start` (without `--password-login`), and `--help`.
- **Blocked from sandbox:** `discord serve` and `--password-login`.
- **Always requires per-action approval (`allowTimedGrant: false`; pass `timeoutMs: 600000`):** `send` (high risk), `slash` (high risk), `voice join`/`leave` (medium risk), `daemon stop` (high risk), and any unknown subcommand.

## Autonomous Heartbeat Restrictions

- During autonomous heartbeats, **all approval-gated live TSMC mutations** and **all Discord write/voice/stop actions** are **hard-denied** by the broker.
- Read-only monitoring checks (`mc live status`, `mc players --target live`, `discord read`, etc.) remain allowed on heartbeats.
