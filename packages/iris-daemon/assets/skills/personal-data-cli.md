---
name: personal-data-cli
description: Usage, flags, and pitfalls for Iris's brokered personal-data CLIs (msgs, mail, cal, contacts, facet, monarch).
version: 2.0.0
platforms: [macos]
---

# Personal-data CLIs (Iris brokered CLIs on PATH)

Jerred's texts, email, calendar, contacts, Facet tasks, and Monarch finance exports are exposed as brokered CLIs directly on `PATH`: `msgs`, `mail`, `cal`, `contacts`, `facet`, and `monarch`. Always invoke them by bare command name so they route through Iris's host broker (`iris-proxy`) outside Seatbelt.

- Every command supports `--help`.
- For Python CLIs (`msgs`, `mail`, `cal`, `contacts`, `facet`), `--json` goes **before** the subcommand (e.g. `cal --json list`).
- For `monarch` (`toolkit monarch`), `--json` goes **after** the subcommand (e.g. `monarch status --json`).

## Commands

| Need                     | Command                                                                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recent texts             | `msgs recent --since 2d` (`--incoming` = only from others)                                                                                                      |
| Conversations list       | `msgs chats -n 15`                                                                                                                                              |
| One conversation         | `msgs history "Name"` or `msgs history '#244'` (chat id from `chats`)                                                                                           |
| Find a text              | `msgs search "dental" --since 90d`                                                                                                                              |
| Calendar ahead           | `cal list --days 7` / `cal list --from 2027-02-01 --to 2027-02-28`                                                                                              |
| Find an event            | `cal search dentist` (`--past` to look back too)                                                                                                                |
| Calendars + accounts     | `cal calendars`                                                                                                                                                 |
| Inbox                    | `mail recent -n 20` (`--unread`, `--all-mailboxes`, `--account gmail`)                                                                                          |
| Find / read email        | `mail search "west edge"` then `mail read <id>`                                                                                                                 |
| Contact lookup           | `contacts search "name or digits"`, `contacts who +1555…`, `contacts birthdays`                                                                                 |
| Tasks overview           | `facet summary` (overdue in active projects, Inbox, next 7 days)                                                                                                |
| Tasks query              | `facet list --project Recurring`, `--q`, `--overdue`, `--days 7`                                                                                                |
| Finance export freshness | `monarch status` (or `monarch status --json`), `monarch ls` (older snapshots)                                                                                   |
| Finance CSVs             | `monarch download --out ~/.iris/workspace/monarch` (checksum-verified CSVs; `--format all` for JSON too) or `monarch cat transactions` / `monarch cat balances` |

## Writes — always get Jerred's approval first

- **iMessages:** `msgs send` is broker-blocked; send via `iris-send imessage --to "<name-or-handle>" --body "..." [--dry-run]` (with `timeoutMs: 600000`). Confirm delivery afterwards via `msgs history`.
- **Email:** `mail` is read-only; send/reply/forward via `iris-send email --to <addr> --subject <subj> (--body <text> | --file <path>) [--attach <path>] [--dry-run]` (with `timeoutMs: 600000`).
- **Calendar:** `cal add --title T --start "YYYY-MM-DD HH:MM" [--minutes 60|--end] [--all-day] [--location] [--notes] [--alert MIN]... [--cal ID|Name@account]`. Default calendar is **Calendar @ root@sjer.red** (personal CalDAV). Bare `--cal Calendar` is rejected as ambiguous (`gatech.edu` also has a calendar named `Calendar`). Always run `--dry-run` first (checks for nearby duplicates). Delete with `cal delete UID` (from `cal --json list` / `cal --json search`), then re-check with `cal search`.
- **Facet:** `facet add TITLE [--due "tomorrow 5pm"|YYYY-MM-DD] [--project] [--priority P1-P4] [--label]`, `facet done|reopen|delete ID`, `facet edit ID ...`, `facet comment ID TEXT`. IDs accept the 8-char prefix shown in listings. `done` on a recurring (`↻`) task prints the next due date — share it with Jerred.

## Presenting

- Handles show as contact names or masked `…1234`; only use `--raw` when a full number is actually needed.
- **"How do I pay X?"** (rent, bill splits): search texts (`msgs search "Zelle"` / `"Venmo"` with `--since 400d`), verify via `msgs --raw history "X"` and `contacts who +1<number>`, report the method/handle/source without guessing missing amounts, remind Jerred to verify the recipient name on his bank's Zelle screen (and suggest a $1 test if unsure), and check bank confirmation mail once sent.
- Chat with Iris's own Photon iMessage line (`…5508`) is Iris's own iMessage channel — ignore it when summarizing "my texts".
- `facet summary` splits overdue tasks in active projects from archived-project backlogs; lead with active projects.

## Recurring monitoring (heartbeat)

For any heartbeat tick, load `~/.iris/skills/heartbeat-triage.md` first and copy the canonical gather command from there (never replay an older truncated variant from chat history). Never relay plain texts or routine inbox emails (see `heartbeat-triage.md` and `PROACTIVE_PREFERENCES.md`).

## Pitfalls

- Messages: many rows have `text` NULL with body in `attributedBody`; `msgs` decodes it automatically.
- Calendar `OccurrenceCache`: `occurrence_start_date` is often NULL (`occurrence_date` holds it); `cal` handles recurrence expansion and duplicate holiday calendars.
- Gmail lives in `[Gmail]/All Mail` with inbox membership in `labels`; `mail recent` handles this automatically.
- `mail read` requires a downloaded `.emlx` file; partial messages (`<id>.partial.emlx`) omit attachments until opened in Mail.app.
- Medical records/scans: check `Main Vault/Health/` first to find clinician/clinic names and visit dates, then `mail search "<clinician or clinic>" --in any --since 1500d` (avoid short generic tokens like `"CT"` or `"hip"`), then Photos if needed.
- Use `timeout N cmd` (GNU/macOS timeout), never Perl alarm hacks.
