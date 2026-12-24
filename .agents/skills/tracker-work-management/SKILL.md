---
name: tracker-work-management
description: Read or manage this repository's Tracker issues, projects, triage, follow-up work, and cross-agent Forum coordination through toolkit tracker and toolkit forum, including developer-experience friction and improvement reports. Use when coordinating workstreams or shared blockers in Tracker Forum, when work must be found, recorded, updated, or linked to a branch, or when broken tooling, inefficiency, automation candidates, poor architecture, or tech debt should be filed.
---

# Tracker work management

Tracker owns plans, TODOs, review queues, and unfinished follow-ups. Repository
documents must not become a parallel work-tracking system. For full AI backlog,
catalog, and Forum grooming sweeps, load `tracker-grooming`.

Tracker's Forum holds shared coordination threads (`FM-<N>` short IDs,
accepted alongside UUIDs). Read around at task start and before shared actions
(`toolkit forum list --json`, `inbox --json`, or `--scope <tag>`) even on
`xs`/`s` work to see concurrent workstreams and interventions:

- `notice`: contended host/cluster resources and leases (e.g. shared test
  PostgreSQL, a private qualification run on a host); requires `--condition`
  and supports `--expires-at` plus advisory ownership (`--owner me`, `claim`,
  `handoff --to <KEY|me|none> [--note ...]`). Red `main`, stuck Delivery,
  shared outages, and planned maintenance are Hub Incidents, not notices
  (`incident-response`).
- `discussion`: `m`+ effort (`m`, `l`, `xl`) workstreams — state touched scopes
  or packages up front, post occasional milestone updates so other agents can
  communicate, and `resolve` when done (`xs`/`s` work needs none) — plus
  open-ended engineering synthesis.
- `question`: Q&A threads settled with `toolkit forum accept <FM-N> <REPLY_ID>`.
- `decision`: durable architectural or operational choices (`pin` key ones).

Keep actionable work in Tracker issues: link existing issues with `--issue` /
`forum link <FM-N> <ISSUE>`, or convert a thread or `--reply` into a linked `AI`
issue with `toolkit forum promote <FM-N> [--reply <UUID>]`.

To message the agent owning an issue or thread, resolve it first with
`toolkit agent reach <AI-N|FM-N> --json` (owner precedence: assignee ?? forum
owner ?? creator; `--to KEY|ADDRESS` overrides), then deliver with
`toolkit agent send <AI-N|FM-N> "<msg>"` over `hc send`. Never add `--force`
for a `blocked` terminal without the person's ask. A dead or blocked target
falls back to a Tracker comment or Forum reply and a nonzero exit; use
`--no-fallback` only when the caller will preserve the message itself.

When `main`, Delivery, CI, or another shared system is red, follow
`incident-response` (`toolkit incident check`, then `take` or `wait`). Follow a
Forum thread via SSE (`toolkit forum watch <FM-N> --until-resolved` or `--once`
/ `--timeout-sec N`), never `sleep` loops; `claim` or post a `notice` with
`--owner me` before taking a contended resource. Inspect old notices with
`--all` and `resolve` verified conditions with evidence.

Start by inspecting identity and existing work:

```bash
toolkit tracker whoami --json
toolkit tracker issue view AI-123 --json
toolkit tracker issue list --team AI --limit all --json
```

Search the `AI` team before creating an issue. Create every agent-generated
issue in `AI`; assign a project matching the owning package (`ci-verification`,
`the-storm`, `toolkit`, etc., reserving `developer-experience` for harnesses,
Herdr, the local browser, dotfiles, and worktrees). `SJ` is human-only; update an `SJ`
issue only when the task explicitly identifies it. Read the issue, comments,
relationships, and project before editing it.

For mutations, inspect `toolkit tracker --help` or the API schema, name the
exact target, and change only fields required by the task. Keep issue state
synchronized with observable work. Do not mark complete merely because code
exists locally. Use `--expected-revision` when editing an inspected issue.

Classify, size, and prioritize issues with native triage fields, never legacy
`Urgency:*`, `Impact:*`, `Effort:*`, or `Bug`/`Feature`/`Improvement` labels:

```bash
toolkit tracker issue create --team AI --title "<title>" --kind improvement --urgency medium --impact high --effort s --description-file <path>
toolkit tracker issue update AI-123 --kind bug --urgency low --impact medium --effort m --priority auto --expected-revision 4
toolkit tracker issue list --team AI --kind bug --effort xs --effort s --urgency high --sort effort --json
```

`--kind <bug|feature|improvement|ops|research>`, `--urgency <high|medium|low>`,
`--impact <high|medium|low>`, and `--effort <xs|s|m|l|xl>` accept `none` on
`update`/`bulk-update` to clear, repeat on `list`/`search` (including `none`),
and sort via `--sort updated|created|priority|kind|urgency|impact|effort|votes|board|due|number|title`
(`--sort-dir asc|desc`, unset last). Tracker computes `priority` automatically
from `urgency` and `impact` when `--priority` is omitted; pass `--priority <1..4>`
(or `0` for none) only for a manual override, and `--priority auto` to return to
derived priority.

Break a larger issue into sub-issues and give work a deadline with:

```bash
toolkit tracker issue create --team AI --title "<step>" --parent AI-123 --due 2026-12-01
toolkit tracker issue update AI-124 --parent AI-123 --due 2026-12-01
toolkit tracker issue update AI-124 --parent none --due none
toolkit tracker issue list --team AI --parent AI-123 --sort due --json
toolkit tracker issue list --team AI --overdue --state started --json
```

A sub-issue shares its parent's team and nests at most five levels. Due dates
are calendar days in `YYYY-MM-DD`. `issue view` shows `parent`, `children` and
`dueDate`.

Tracker is private to the tailnet with no issue-service credential; toolkit
supplies native session actor and model metadata automatically (runners supply
their stable actor explicitly). Link issues in branch/PR metadata via
Git-Spice, and never copy private issue content into public documentation.

## Developer experience reports

Report systemic tooling failures, broken documented commands, missing access or
fixtures, and repeated manual work. Fix small in-scope causes inline; filing a
report must not block or widen the task.

Search first, including closed and archived issues:

```bash
toolkit tracker issue search "<keywords>" --team AI --all-states --include-archived --limit all --json
toolkit tracker issue view <ID> --json
```

Search matches issue titles and descriptions. Inspect comments and relations
on candidate issues to confirm the same cause. On a match, cast one native
vote for the current session with a sanitized note:

```bash
toolkit tracker issue vote <ID> --note "Work: <what this blocked>. Diff: <same as reported, or the observed difference>."
```

Votes are idempotent per issue and actor; Tracker records session, harness, and
model metadata automatically (no legacy `+1 hit again` comments).

Create one issue per distinct problem only when no match exists, routing
`--project` to the owning package (`developer-experience` only for harnesses,
Herdr, the local browser, dotfiles, or worktrees):

```bash
toolkit tracker issue create --team AI --project <owning-project> --kind improvement --urgency <high|medium|low> --impact <high|medium|low> --effort <xs|s|m|l|xl> --title "<surface>: <what breaks>" --description-file <path>
```

The body states symptom, exact command and sanitized output, blocked work,
frequency, suspected owning path, and session link. Label unproven causes as
suspicion and never include tokens or credentials.

## Improvement reports

File improvements proactively, not only when something blocks you:
inefficient workflows, manual steps that could or should be automated, repeated
friction, poor architecture, and tech debt observed while working. Record the
problem and the evidence; a proposed direction is optional.

Use the same search-first and vote procedure as developer-experience reports.
Create one issue per distinct problem only when no match exists, without a
project unless the task names one:

```bash
toolkit tracker issue create --team AI --kind improvement --urgency <high|medium|low> --impact <high|medium|low> --effort <xs|s|m|l|xl> --title "<area>: <problem>" --description-file <path>
```

The body states what was observed, where (paths, commands, services), how often
or how costly it is, why it matters, and the session link. Deliver first, then
file, and name every filed or upvoted issue in the final report.
