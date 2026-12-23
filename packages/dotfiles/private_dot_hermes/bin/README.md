# ~/.hermes/bin — personal-data CLIs for Hermes

Small Python 3.9 stdlib scripts (`/usr/bin/python3`) for Jerred's Mac data. Reads hit
the apps' local SQLite databases read-only through `~/.hermes/AppleData.app`
(fast, no osascript approval prompts); writes go through app scripting (JXA) or
the Facet REST API.

| Command    | Reads                          | Writes (ask Jerred first)                |
| ---------- | ------------------------------ | ---------------------------------------- |
| `msgs`     | chats, recent, history, search | `send` (has `--dry-run`)                 |
| `cal`      | calendars, list, search        | `add`, `delete` (`--dry-run`)            |
| `mail`     | accounts, recent, search, read | —                                        |
| `contacts` | search, birthdays, who         | —                                        |
| `facet`    | summary, list, projects, show  | add, done, reopen, edit, comment, delete |
| `monarch`  | status, ls, download, cat      | —                                        |

Each command has `--help`; global `--json` for machine output (put it before the subcommand).
Shared code: `_mac.py`. Docs for the agent: the `personal-data-cli` skill.

## Data sources

- Messages: `~/Library/Messages/chat.db`
- Calendar: `~/Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb` (OccurrenceCache = expanded recurrences)
- Mail: `~/Library/Mail/V10/MailData/Envelope Index` + `.emlx` files
- Contacts: `~/Library/Application Support/AddressBook/Sources/*/AddressBook-v22.abcddb`
- Facet: `https://tasknotes.tailnet-1a49.ts.net/api/v1`, token `MCP_FACET_API_KEY` in `~/.hermes/.env`
- Monarch exports: `https://seaweedfs-s3.tailnet-1a49.ts.net/monarch-exports`, scoped read-only keys `MONARCH_EXPORT_S3_ACCESS_KEY_ID` and `MONARCH_EXPORT_S3_SECRET_ACCESS_KEY` in `~/.hermes/.env`

Needs Full Disk Access on `~/.hermes/AppleData.app` (`com.jerred.hermes.apple-data`,
signed with Jerred's Developer ID). Grant it once on the Jobs display. Rebuilds
signed with that same identity keep the grant. Do not grant it to Hermes's
Python or to `/usr/bin/python3`. Writes still prompt on the Jobs display.
