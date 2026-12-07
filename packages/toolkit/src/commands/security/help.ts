export const SECURITY_HELP = `toolkit security <COMMAND> [SUBCOMMAND] [OPTIONS]

Composable primitives for Hub's security attack-surface store (/api/security).

Commands:
  summary --project <slug>
  projects <list|get|upsert|delete>
  submodules <list|upsert|delete> --project <slug>
  points <list|get|upsert|delete|connect|disconnect>
  findings <list|get|upsert|update|delete>
  scans <list|get|log|delete>
  learnings <list|add|update|delete>
  stale --project <slug> [--mark] [--repo-root <dir>]

Global options:
  --json                 Emit JSON on stdout
  --url <hubUrl>         Override Hub base URL (also HUB_URL / OPS_DASHBOARD_URL)
  --actor-key <key>      Override actor key for writes
  --actor-kind <kind>    Override actor kind (human|agent|runner|system)
  --actor-name <name>    Override actor display name
  --help, -h             Print help (works on any subcommand)

Run \`toolkit security <command> --help\` for detailed subcommand flags.
`;

const SUBCOMMAND_HELP: Readonly<Record<string, string>> = {
  summary: `toolkit security summary --project <slug> [--json] [--url <hubUrl>]

Compact overview of project coverage %, stale/unverified counts, open findings
by severity, recent scans, and learnings count.
`,
  projects: `toolkit security projects <list|get|upsert|delete> [OPTIONS]

  list
  get <slug>
  upsert --slug <slug> --name <name> [--repo-url <url|none>]
         [--default-branch <branch>] [--description <text>|--description-file <path>]
  delete <slug>
`,
  submodules: `toolkit security submodules <list|upsert|delete> --project <slug> [OPTIONS]

  list --project <slug>
  upsert --project <slug> --slug <slug> --name <name>
         [--exposure unknown|public|tailnet|internal|local]
         [--description <text>|--description-file <path>]
         [--path-glob <glob>...] [--sort-order <n>]
  delete <slug> --project <slug>
`,
  points: `toolkit security points <list|get|upsert|delete|connect|disconnect> [OPTIONS]

  list --project <slug> [--submodule <slug>] [--lane <lane>] [--status <status>]
       [--search <q>] [--limit <n>]
  get <id>
  upsert --project <slug> --file <path|->
  upsert --project <slug> --submodule <slug> --lane <lane> --title <title>
         --file-path <path> [--submodule-name <name>] [--key <key>]
         [--symbol <sym>] [--line-start <n>] [--line-end <n>]
         [--status unverified|verified|stale] [--verified-commit <sha>]
         [--description <text>|--description-file <path>]
         [--notes <text>|--notes-file <path>] [--metadata-json <json>]
  delete <id>
  connect --project <slug> --from <pointId> --to <pointId>
          [--relation <rel>] [--note <text>]
  disconnect <connectionId>

Lanes: entry_point, trust_boundary, access_control, sink, security_config
Statuses: unverified, verified, stale
`,
  findings: `toolkit security findings <list|get|upsert|update|delete> [OPTIONS]

  list [--project <slug>] [--submodule <slug>] [--status <status>...]
       [--severity <sev>...] [--category <cat>] [--search <q>] [--focus] [--limit <n>]
  get <ref>                          Accepts SEC-N, N, or UUID
  upsert --project <slug> --file <path|->
  upsert --project <slug> --title <title> --severity <sev> --category <cat>
         [--submodule <slug>] [--scan-id <id>] [--fingerprint <fp>] [--cwe <cwe>]
         [--impact <text>] [--description <text>|--description-file <path>]
         [--reproduction <text>|--reproduction-file <path>]
         [--reproduction-status none|partial|ready]
         [--status open|in_progress|fixed|accepted_risk|false_positive]
         [--commit <sha>] [--tracker-issue <key>]
         [--notes <text>|--notes-file <path>] [--point-id <id>...]
  update <ref> [same optional fields; pass none to clear nullable fields]
  delete <ref>

Severities: critical, high, medium, low, info
Statuses: open, in_progress, fixed, accepted_risk, false_positive
`,
  scans: `toolkit security scans <list|get|log|delete> [OPTIONS]

  list --project <slug> [--limit <n>]
  get <id>
  log --project <slug> --title <title> [--kind <kind>] [--commit <sha>]
      [--pr <n>] [--scope <text>] [--summary <text>|--summary-file <path>]
      [--stats-json <json>] [--started-at <iso>] [--finished-at <iso>]
  delete <id>
`,
  learnings: `toolkit security learnings <list|add|update|delete> [OPTIONS]

  list --project <slug> [--submodule <slug>] [--tag <tag>] [--search <q>] [--limit <n>]
  add --project <slug> --title <title> (--body <text>|--body-file <path>)
      [--submodule <slug>] [--tag <tag>...]
  update <id> --project <slug> --title <title> (--body <text>|--body-file <path>)
         [--submodule <slug|none>] [--tag <tag>...]
  delete <id>
`,
  stale: `toolkit security stale --project <slug> [--mark] [--repo-root <dir>] [--reason <text>] [--json]

Compares verified points' verifiedCommit SHAs against local git HEAD via
\`git diff --name-only <sha>..HEAD\`. With --mark, marks matching points stale
in Hub.
`,
};

export function helpForSecurityCommand(command: string | undefined): string {
  if (command === undefined) return SECURITY_HELP;
  return SUBCOMMAND_HELP[command] ?? SECURITY_HELP;
}
