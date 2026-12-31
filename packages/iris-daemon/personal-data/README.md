# Iris personal-data CLIs

Small Python 3.9 stdlib scripts (`/usr/bin/python3`) deployed to `~/.iris/app/personal-data` and invoked through Iris's host broker (`iris-proxy`). Reads hit the apps' local SQLite databases read-only through `~/.iris/app/AppleData.app` (fast, no osascript approval prompts); writes go through app scripting (JXA) or the Facet REST API.

| Command    | Reads                          | Writes (ask Jerred first)                |
| ---------- | ------------------------------ | ---------------------------------------- |
| `msgs`     | chats, recent, history, search | `send` (brokered via `iris-send`)        |
| `cal`      | calendars, list, search        | `add`, `delete` (`--dry-run`)            |
| `mail`     | accounts, recent, search, read | — (email sending via `iris-send email`)  |
| `contacts` | search, birthdays, who         | —                                        |
| `facet`    | summary, list, projects, show  | add, done, reopen, edit, comment, delete |

Finance exports (`monarch`) route through `~/.iris/app/toolkit monarch` with `MONARCH_EXPORT_S3_*` credentials injected from `~/.iris/secrets/env`.

The Storm's forum (`storm-forum`) routes through `~/.iris/app/toolkit storm-forum` with `STORM_FORUM_API_KEY` injected from `~/.iris/secrets/env`. No other tool receives that key. [Toolkit's README](../../toolkit/README.md#the-storm-forum) says how to create it.

Each Python CLI has `--help`; pass `--json` before the subcommand (`cal --json list`). For `monarch` (`toolkit monarch`), pass `--json` after the subcommand (`monarch status --json`).

## Data sources

- Messages: `~/Library/Messages/chat.db`
- Calendar: `~/Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb` (`OccurrenceCache` = expanded recurrences)
- Mail: `~/Library/Mail/V10/MailData/Envelope Index` + `.emlx` files
- Contacts: `~/Library/Application Support/AddressBook/Sources/*/AddressBook-v22.abcddb`
- Facet: `https://tasknotes.tailnet-1a49.ts.net/api/v1`, token `MCP_FACET_API_KEY` in `~/.iris/secrets/env`
- Monarch exports: `https://seaweedfs-s3.tailnet-1a49.ts.net/monarch-exports`, scoped read-only keys `MONARCH_EXPORT_S3_ACCESS_KEY_ID` and `MONARCH_EXPORT_S3_SECRET_ACCESS_KEY` in `~/.iris/secrets/env`

Needs Full Disk Access on `~/.iris/app/AppleData.app` (`com.jerred.iris.apple-data`, signed with Jerred's Developer ID during deploy). Grant it once on `jobs`'s display; subsequent deploys signed with the same identity keep the grant. Do not grant FDA to `/usr/bin/python3`.
