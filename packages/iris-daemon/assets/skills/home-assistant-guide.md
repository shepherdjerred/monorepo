---
name: home-assistant-guide
description: Home Assistant CLI (ha / toolkit ha) commands, instant vs approval-gated domains, and autonomous-heartbeat restrictions.
version: 1.0.0
platforms: [macos]
---

# Home Assistant CLI (`ha` / `toolkit ha`)

Invoke `ha` or `toolkit ha` by bare command name on `PATH` so it routes through Iris's host broker outside Seatbelt. The Home Assistant URL and credentials stay outside the sandbox — `--url` and `--token` overrides are denied by the broker.

## Commands

| Need                               | Command                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Check connectivity & instance info | `ha status`                                                                                                   |
| List entity states                 | `ha states [--domain <d>] [--search <q>] [--state <s>]` (aliases `ls`, `list`)                                |
| Inspect one entity                 | `ha state <entity_id>` (alias `get`)                                                                          |
| List available domains & services  | `ha services`                                                                                                 |
| Call a service                     | `ha call <domain.service> --entity <entity_id> [--data '<json>'] [--dry-run]`                                 |
| State history                      | `ha history [--entity <id>] [--hours <n>]`                                                                    |
| Logbook entries                    | `ha logbook [--entity <id>] [--hours <n>]`                                                                    |
| Evaluate Jinja2 template           | `ha template '<jinja>'`                                                                                       |
| Automations                        | `ha automations list` (read-only); `ha automations <enable\|disable\|trigger\|...> <target>` (approval-gated) |
| Fire a custom event                | `ha fire <event_type> [--data '<json>']` (approval-gated)                                                     |

## Instant vs. Approval-Gated Domains

- **Executes immediately (no approval prompt):**
  - All read-only subcommands (`status`, `states`/`ls`/`list`, `state`/`get`, `services`, `history`, `logbook`, `template`, `automations list`/`ls`, `--help`) and any `--dry-run` call.
  - Everyday room and comfort controls on `ha call <domain.service>` (non-destructive services only): `light`, `climate`, `switch`, `fan`, `media_player`, `scene`, `input_boolean`, `input_number`, `input_select`, `input_text`, `input_datetime`, `input_button`, `notify`, `vacuum`, `humidifier`, `water_heater`, `number`, `select`, `button`, `timer`, `counter`, `tts`, `todo`, `shopping_list`, `remote`.
- **Pauses for Jerred's approval (pass `timeoutMs: 600000`).** He can allow one blind, script, automation or event for longer. Locks, alarms, garage doors, gates, doors and destructive services ask every time:
  - Sensitive domains such as `lock`, `alarm_control_panel`, `cover`, `script`, `automation`, `homeassistant`, `camera`, `siren`, `valve`, and any domain outside the everyday list above.
  - Destructive services on any domain (`reload`, `restart`, `stop`, `shutdown`, `delete`, `remove`, `reset`, `erase`).
  - Mutating automation commands (`ha automations enable|disable|trigger|...`) and custom events (`ha fire ...`).

## Autonomous Heartbeat Restrictions

- During autonomous heartbeats, **all sensitive / approval-gated Home Assistant mutations** (locks, alarms, covers, scripts, automations, events, destructive services) are **hard-denied** by the broker.
- Never attempt sensitive Home Assistant mutations during autonomous heartbeats — ask Jerred in an interactive chat instead.
