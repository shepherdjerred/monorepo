---
name: security-surface
description: Query and update Hub's security attack-surface store (projects, submodules, security points, connections, findings, scans, learnings, and git-diff staleness) through `toolkit security`. Use for security reviews, mapping attack surfaces, logging findings, or checking whether verified security points went stale.
---

# Security surface

Hub's security module (`/api/security`, UI at `/security`) stores attack-surface
inventory, findings, scan logs, and reusable learnings. `toolkit security`
exposes composable read/write primitives with no prescribed workflow — combine
only the commands that fit your task.

Hub URL resolves from `--url`, then `HUB_URL`, then `OPS_DASHBOARD_URL` /
`~/.toolkit/config.toml`, defaulting to Hub on the tailnet. Every command
accepts `--json`, `--url <hubUrl>`, and `--help`. Writes attach the native
session actor (`--actor-key`, `--actor-kind`, `--actor-name` override it).

## Primitives

- **Summary:** `toolkit security summary --project <slug> [--json]` — coverage
  %, stale/unverified counts, open findings by severity, recent scans, and
  learnings count.
- **Projects:** `toolkit security projects <list|get|upsert|delete>`
  - `upsert --slug <slug> --name <name> [--repo-url <url>] [--default-branch <branch>] [--description <text>]`
- **Submodules:** `toolkit security submodules <list|upsert|delete> --project <slug>`
  - `upsert --project <slug> --slug <slug> --name <name> [--exposure <level>] [--description <text>] [--path-glob <glob>...]`
- **Points & graph:** `toolkit security points <list|get|upsert|delete|connect|disconnect>`
  - `list --project <slug> [--submodule <slug>] [--lane <lane>] [--status <status>] [--search <q>] [--limit <n>]`
  - `upsert --project <slug> (--file <path|-> | --submodule <slug> --lane <lane> --title <title> --file-path <path> [--key <key>] [--symbol <sym>] [--line-start <n>] [--line-end <n>] [--status <status>] [--verified-commit <sha>] [--description <text>] [--notes <text>])`
  - `connect --project <slug> --from <pointId> --to <pointId> [--relation <rel>] [--note <text>]`
  - `disconnect <connectionId>`
- **Findings:** `toolkit security findings <list|get|upsert|update|delete>`
  - `<ref>` accepts `SEC-N`, `N`, or the finding UUID.
  - `list [--project <slug>] [--submodule <slug>] [--status <status>...] [--severity <sev>...] [--category <cat>] [--search <q>] [--focus] [--limit <n>]`
  - `upsert --project <slug> (--file <path|-> | --title <title> --severity <sev> --category <cat> [--submodule <slug>] [--fingerprint <fp>] [--cwe <cwe>] [--impact <text>] [--description <text>|--description-file <path>] [--reproduction <text>|--reproduction-file <path>] [--reproduction-status <status>] [--status <status>] [--commit <sha>] [--tracker-issue <key>] [--notes <text>] [--point-id <id>...])`
  - `update <ref>` accepts the same optional fields (`none` clears nullable fields or `--point-id none` clears point links).
- **Scans:** `toolkit security scans <list|get|log|delete>`
  - `log --project <slug> --title <title> [--kind <kind>] [--commit <sha>] [--pr <n>] [--scope <text>] [--summary <text>|--summary-file <path>] [--stats-json <json>]`
- **Learnings:** `toolkit security learnings <list|add|update|delete>`
  - `add --project <slug> --title <title> (--body <text>|--body-file <path>) [--submodule <slug>] [--tag <tag>...]`
  - `update <id> --project <slug> --title <title> (--body <text>|--body-file <path>) [--submodule <slug|none>] [--tag <tag>...]`
- **Local staleness:** `toolkit security stale --project <slug> [--mark] [--repo-root <dir>] [--json]`
  - Groups verified points by `verifiedCommit`, runs `git diff --name-only <sha>..HEAD`
    locally, matches normalized `filePath` values, and reports unknown or
    unreachable commits in `unknownCommits` without crashing. Pass `--mark` to
    mark matched points `stale` in Hub.

## Batch JSON upsert shapes

`points upsert --project <slug> --file <path|->` accepts a single point object,
an array of points, or `{ "points": [...] }` (missing submodules are created
automatically):

```json
[
  {
    "submoduleSlug": "auth",
    "lane": "entry_point",
    "title": "POST /login",
    "filePath": "src/routes/login.ts",
    "symbol": "handleLogin",
    "lineStart": 12,
    "lineEnd": 48,
    "status": "verified",
    "verifiedCommit": "a1b2c3d4",
    "notes": "Rate limited and uses constant-time password verification."
  }
]
```

`findings upsert --project <slug> --file <path|->` accepts a single finding
object, an array of findings, or `{ "findings": [...] }` (`projectSlug` defaults
to `--project`):

```json
{
  "submoduleSlug": "auth",
  "fingerprint": "auth:sqli-login",
  "title": "SQL injection in login lookup",
  "severity": "high",
  "category": "injection",
  "cwe": "CWE-89",
  "impact": "Authentication bypass",
  "reproductionStatus": "ready",
  "status": "open",
  "pointIds": ["<point-uuid>"]
}
```

## Enums

| Field                | Values                                                                       |
| -------------------- | ---------------------------------------------------------------------------- |
| `lane`               | `entry_point`, `trust_boundary`, `access_control`, `sink`, `security_config` |
| `status` (point)     | `unverified`, `verified`, `stale`                                            |
| `exposure`           | `unknown`, `public`, `tailnet`, `internal`, `local`                          |
| `severity`           | `critical`, `high`, `medium`, `low`, `info`                                  |
| `status` (finding)   | `open`, `in_progress`, `fixed`, `accepted_risk`, `false_positive`            |
| `reproductionStatus` | `none`, `partial`, `ready`                                                   |

Full flag reference: `packages/toolkit/README.md` ("Security") or
`toolkit security <command> --help`.
