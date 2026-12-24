---
name: tracker-grooming
description: Run a full, subagent-driven grooming pass across the AI Tracker backlog, project/label/view catalog, issue hierarchy, typed relations, and active Tracker Forum. Use when asked to groom Tracker, drain Triage, audit all AI issues, deduplicate/merge issues, reshape projects/views/labels, or clean up stale Forum threads.
---

# Tracker grooming

Use this skill for full or scoped grooming sweeps of the `AI` Tracker team and
active Tracker Forum. It enforces 100% issue coverage, codebase-verified
closures, concurrency-safe single-coordinator mutations, and zero accidental
changes to `SJ` or in-flight work.

## Non-negotiable guardrails

- **Scope strictly to `AI`:** Never mutate `SJ` issues (or archive projects
  referenced by `SJ`, such as `continuous-ops` or `hermes`) unless the user
  explicitly authorizes specific `SJ` IDs. Verify `SJ` 0-diff on readback.
- **Protect in-flight work:** Build a Protected In-Flight Map from open PRs
  (`gh pr list --state open`), active Forum threads, and recently active
  `In Progress`/`In Review` issues. Never close or demote a protected issue
  without verifying its PR merged on `main`.
- **Evidence-gated closures only:** Close `Done` only with exact commit SHA,
  merged PR, or live-tree/cluster proof AND verify no live-deployment or human
  acceptance remains. If source landed but live/human acceptance remains, keep
  open, narrow title/description to the remaining acceptance, and tag
  `agent:needs-human` when human-gated. Close `Canceled` only with explicit
  retirement/supersession proof.
- **Zero signal loss on duplicates:** Before closing as `Duplicate`, roll any
  unique repro details, file paths, and vote counts into the canonical issue
  (comment or description update) and add a native `duplicate` relation.
- **No agent dispatch labels:** Autonomous agent dispatch uses native Tracker
  assignments (`dispatch.enqueue` / the Issue Detail **Agent** section /
  `toolkit agent dispatch`), not queue labels (`agent:ready`,
  `agent:autonomous`, `agent:codex`, `agent:queued`, or `agent:blocked`). Never
  create or apply dispatch labels during grooming; represent external
  dependencies with native `blocks`/`blocked-by` relations.
- **Single-coordinator mutations:** Subagents run strictly read-only against
  Tracker, Forum, and the repo, writing structured JSON reports to an isolated
  scratch directory. Only the coordinator mutates Tracker/Forum, using
  `--expected-revision <N>` on every update.

## End-to-end procedure

### Phase 0 — Freeze, announce, and shard

1. Post a scoped Forum `discussion` (`--scope tracker`) announcing the pass and
   inviting owners of unlinked in-flight issues to reply.
2. Freeze fresh snapshots to a scratch directory (`base_ai.json`, `base_sj.json`,
   `base_projects.json`, `base_labels_ai.json`, `base_views_ai.json`,
   `base_forum_active.json`, `base_open_prs.json`, `base_recent_commits.txt`).
3. Build `protected_inflight.json` and fuzzy `overlap_candidates.json` (open vs
   open and open vs recently `Done`).
4. Partition **100%** of open unarchived `AI` issues (both groomed `Backlog`/
   `Active` and `Triage`) into 8–10 deterministic, mutually exclusive,
   collectively exhaustive (MECE) domain shards (`sum == total`,
   `intersection == ∅`), plus separate views for Active issues (`A1`),
   open parents/hierarchy anomalies (`A2`), closed issues missing a project,
   and active Forum threads (`F1` notices/questions/idle `>= 5d`; `F2` recent
   `< 5d`). See [subagent-protocol](references/subagent-protocol.md).

### Phase 1 — Catalog governance (projects, labels, saved views)

Audit projects against `packages/README.md`, labels, and AI saved views before
issue sharding so every subagent routes to the final canonical taxonomy. Confirm
any project creation/archival or view redesign with the user if not already
authorized, then apply via `toolkit tracker` / `toolkit tracker api --mutation`.
See [rubric-and-mutations](references/rubric-and-mutations.md).

### Waves A, B, and D — Parallel read-only subagent audits

Define or invoke read-only auditor subagents (writing only their assigned JSON
report under scratch) in parallel:

- **Wave A (`A1`, `A2`):** Audit all `In Progress`/`In Review`/`Todo` issues
  against `main`, open PRs, and live cluster/service state (`A1`), and all open
  parent/epic trees, closed-parent orphans, all-done parents, project
  mismatches, and umbrella epic opportunities (`A2`).
- **Wave B (`B1..BN`):** Audit **100%** of open `AI` issues in MECE domain
  shards of ~60–120 issues each (including closed-issue project backfills).
  Each subagent must output valid JSON with exact 1:1 ID parity.
- **Wave D (`F1`, `F2`):** Audit **100%** of active Forum threads (excluding
  the grooming announcement thread). Verify notice exit conditions before
  resolving any `notice`, accept answered `question` replies, identify missing
  Forum↔Issue links, and surface uncaptured follow-ups for promotion.

### Wave C — Synthesis & conflict adjudication

Merge all shard reports programmatically, assert 100% ID coverage and zero
schema violations, and adjudicate any disagreements between `A1`, `A2`, and
`B1..BN` (plus any concurrent new `AI` issues filed mid-pass). Enforce strict
closure state parity (`close-done` -> `Done`, `close-canceled` -> `Canceled`,
`close-duplicate` -> `Duplicate`), filter closed children out of new epics,
resolve parent-child cycles or closing parents, and compile one conflict-free
`mutation_manifest.json`.

### Wave E — Coordinator mutation execution

Execute `mutation_manifest.json` in strict dependency order using fresh live
revisions and `--expected-revision`:

1. Create new umbrella epics (`>= 5` coherent open children) and record IDs.
2. Create Forum-promoted `AI` issues and link them to source Forum threads.
3. Apply `Done` and `Canceled` closures with evidence comments.
4. Roll duplicate context into canonical issues, add native `duplicate`
   relations, and close duplicates as `Duplicate`.
5. Apply diff-minimal updates to surviving open issues (skipping no-op diffs):
   canonical `project`, native `kind` (`bug|feature|improvement|ops|research`),
   `urgency`/`impact`/`effort`, `--priority auto`, verified disposition &
   cross-cutting labels (`agent:needs-human`, `flaky`, `windows`, `security`),
   `--parent`, normalized `<Area>: <outcome>` title,
   refreshed description (`--description-file`), and `Triage -> Backlog` drain.
6. Add typed relations (`related`, `blocks`, `blocked-by`).
7. Backfill missing `project` on closed `AI` issues.
8. Apply Forum links, question accepts, and evidence-backed resolutions.
9. Retry any transient client timeout or revision conflict via single-issue
   re-read.

### Phase 7 — Verification readback & closeout

Re-export fresh post-pass snapshots and run automated invariant checks (`SJ`
0-diff, `0` Triage, `0` missing project/triage/type/prefix, `0` priority=0 or
unintended manual overrides, `0` orphan children, all saved views non-empty,
and Forum readback). Resolve the grooming Forum thread with the verified
before/after metrics, and publish a Walkthrough report with `toolkit artifacts`.
See [verification-checklist](references/verification-checklist.md).

## References

- [subagent-protocol](references/subagent-protocol.md): MECE sharding, Protected
  In-Flight Map, subagent brief template, disposition JSON schema, and synthesis.
- [rubric-and-mutations](references/rubric-and-mutations.md): Catalog governance,
  triage/priority/label/title rubrics, closure standards, and exact CLI commands.
- [verification-checklist](references/verification-checklist.md): Post-pass
  readback exports, automated invariant assertions, and closeout deliverables.
