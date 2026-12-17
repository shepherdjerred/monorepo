# Subagent protocol & synthesis

## 1. Frozen baseline & Protected In-Flight Map

Freeze all snapshots in an isolated scratch directory (`mktemp -d` or session
scratch):

```bash
toolkit tracker issue list --team AI --include-archived --limit all --json > "$BASE/base_ai.json"
toolkit tracker issue list --team SJ --include-archived --limit all --json > "$BASE/base_sj.json"
toolkit tracker project list --json > "$BASE/base_projects.json"
toolkit tracker label list --team AI --json > "$BASE/base_labels_ai.json"
toolkit tracker view list --team AI --json > "$BASE/base_views_ai.json"
toolkit forum list --limit 100 --json > "$BASE/base_forum_active.json"
gh pr list --state open --limit 100 --json number,title,headRefName,isDraft,updatedAt,body > "$BASE/base_open_prs.json"
git log --since="<last-groom-date>" --pretty=format:"%h|%ad|%s" --date=short > "$BASE/base_recent_commits.txt"
```

Build `protected_inflight.json` flagging every open `AI` issue that meets any of:

- Referenced (`AI-NNNN`) in an open PR's title, branch name, or body.
- Mentioned or linked in an active Forum thread (excluding the grooming thread).
- In `In Progress` or `In Review` and updated within the last 3 days.

Compute `overlap_candidates.json` (token Jaccard + shared rare domain terms) for
open-vs-open pairs and open-vs-recently-`Done` pairs so subagents spot cross-shard
duplicates and already-shipped twins immediately.

## 2. Deterministic MECE sharding

Partition all unarchived open `AI` issues (both groomed `Backlog`/`Active` and
`Triage`) into 8–10 domain shards of ~50–120 issues each (pre-routing unassigned
and misfiled `developer-experience` Triage items into their likely owning domain
shard so related issues land in the same batch).

Assert before launching any subagent:

- `sum(len(shard) for shard in shards) == len(ai_open)`
- `pairwise_intersection(shards) == ∅`
- Every shard item embeds full metadata, description, parent/child context, and
  precomputed `signals` (`openPRRefs`, `openPRMentions`, `mergedPRMentions`,
  `commitSubjectRefs`, `openForumRefs`).

Build four auxiliary shards:

- `shard_a1_active.json`: all `In Progress`, `In Review`, and `Todo` issues.
- `shard_a2_epics.json`: all open parents (`childCount > 0`), their children,
  closed-parent orphans, and parent-child project mismatches.
- `shard_closed_noproj.json`: unarchived closed `AI` issues missing `project`.
- `shard_f1_forum_stale.json` (all `notice`, `question`, and `discussion` idle
  `>= 5d`, excluding the grooming thread) and `shard_f2_forum_recent.json`
  (`discussion` idle `< 5d`).

## 3. Auditor subagent guardrails

Subagents must:

- NEVER execute any mutating Tracker, Forum, GitHub, or Git/repo command.
- Write ONLY their assigned output JSON under `$BASE/reports/<shard>.json`.
- Inspect comments/relations (`toolkit tracker issue view <ID> --json`), Forum
  replies (`toolkit forum view <FM-N> --json`), live codebase (`rg`, `git log`),
  and where relevant live cluster/service state before recommending a closure.
- Run a local JSON + 1:1 ID parity assertion before replying.

## 4. Required output schemas

### Issue shard report (`reports/b<N>.json`)

```json
{
  "shard": "b1",
  "items": [
    {
      "identifier": "AI-1478",
      "action": "keep|update|close-done|close-canceled|close-duplicate",
      "state": "Backlog|Todo|In Progress|In Review|Done|Canceled|Duplicate",
      "project": "ci-verification",
      "urgency": "high|medium|low",
      "impact": "high|medium|low",
      "effort": "xs|s|m|l|xl",
      "priorityMode": "auto",
      "typeLabel": "Bug|Feature|Improvement",
      "extraLabels": ["flaky"],
      "parent": "AI-1360",
      "relations": [{ "target": "AI-936", "type": "duplicate" }],
      "duplicateOf": "AI-936",
      "contextToMerge": "Unique repro details, file paths, and vote context.",
      "newTitle": null,
      "newDescription": null,
      "evidence": "Exact commit SHA / PR # / live file:line proof.",
      "comment": "Optional closure or status comment."
    }
  ],
  "proposedEpics": [],
  "notes": "Cross-shard handoffs or open questions."
}
```

### Forum shard report (`reports/f<1|2>.json`)

```json
{
  "shard": "f1_forum_stale",
  "items": [
    {
      "identifier": "FM-608",
      "kind": "notice|question|discussion",
      "action": "resolve|keep-open|accept-and-resolve",
      "resolutionNote": "Evidence-backed resolution summary.",
      "acceptReplyId": "uuid-or-null",
      "linkIssues": ["AI-1084"],
      "promoteToIssue": {
        "project": "the-storm",
        "title": "The Storm: ...",
        "typeLabel": "Improvement",
        "extraLabels": [],
        "description": "Concrete scope and evidence."
      },
      "evidence": "PR/commit/issue/live proof."
    }
  ]
}
```

## 5. Cross-shard synthesis & adjudication

Compile all reports into one `mutation_manifest.json` and programmatically check:

1. **100% coverage:** Every frozen open `AI` issue, closed project backfill, and
   active Forum thread is present; query `issue list --team AI` for any brand-new
   issues filed mid-pass and include them.
2. **Conflict adjudication:** Resolve every `A1` vs `B` and `A2` vs `B`
   disagreement explicitly (e.g., prefer `A1` live-verified active state
   transitions; verify any closure-vs-keep split directly against source).
3. **Strict closure state parity:** Force `close-done -> Done`,
   `close-canceled -> Canceled`, `close-duplicate -> Duplicate`.
4. **Graph integrity:** Reject any duplicate target that is itself closing,
   clear/detach any open issue whose parent is closing, deduplicate symmetric
   `related` links, and filter closing IDs out of proposed new epics.
5. **Schema invariants:** Assert zero invalid project slugs, zero missing
   `urgency`/`impact`/`effort`, zero invalid labels, zero `Triage` states on
   open issues, and zero missing `<Area>: <outcome>` title prefixes before executing any
   write.
