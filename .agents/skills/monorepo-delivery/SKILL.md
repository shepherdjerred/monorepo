---
name: monorepo-delivery
description: Deliver changes in this monorepo through Git-Spice, focused checks, Woodpecker CI, automated review, and PR evidence. Use for branches, commits, PRs, CI failures, review findings, or release-readiness claims.
---

# Monorepo delivery

Use `toolkit git-spice` (or `toolkit spice` in isolated Claude worktrees) for
every feature branch and PR operation. A single PR is a stack of one, and every
stack is a git-spice stack. Pass `--no-prompt` in agent shells, and never use
`gs`, hand-roll a stack rebase, create a feature PR with `gh pr create`, run
`gh stack` / `github/gh-stack`, or point PR bases into a chain (git-spice may
register submitted stacks with GitHub's native stack feature itself).

## Work locally

1. Inspect the current branch, worktree, and complete base diff. Preserve
   unrelated edits.
2. Run focused package tasks with Turbo while iterating, then for the whole
   diff: `bunx turbo run build typecheck test lint --filter='...[origin/main...HEAD]'`.
   Skip the one-by-one root ratchets: `toolkit git-spice ... submit` runs
   `bun run gates` (cheap gates and changed packages' lint, merged with
   `origin/main`) and pushes nothing if it fails. It has no bypass, and omits
   `knip`: `bunx turbo run knip --filter=//` after changing exports or deps.
3. Extended tier (never on PRs): commit, run
   `bun run verify:extended -- --filter='...[origin/main...HEAD]'`, amend its
   `Extended-Verified:` line in (`--amend --no-edit --trailer`) or add
   `Extended-Waived: <why>`. A restack keeps it unless a task's inputs changed.
   PRs skip the Playwright lane (unless `ci/ci-playwright/**` changes): run
   `bun run e2e:affected` for touched browser suites (commit first; `-- --base
   <ref>`/`-- --all`; needs `bunx playwright install`; add `-- --linux` for
   `sjer.red` snapshots). Scout-surface PRs run `scout-design-audit-<surface>`
   in check mode; the full Scout matrix and Paper smoke run nightly (for The
   Storm, run `bun run --cwd packages/the-storm test:smoke`).
4. Capture `Demo` material (`before` from `main` first when a prior state
   exists; see `references/demo-evidence.md`; mechanical chores write
   `None — <reason>`). Link the Hub Experiment URL in `## Why`/`## Demo` when
   the PR implements an experiment (`experiments` skill).
5. Stage exact paths and run `bunx lefthook run pre-commit` (enforces `jscpd`).
6. Commit as `type(scope): outcome`; body: `Why`, `What`, `Verification`.
7. Inspect the complete branch diff before submission.

Create the draft PR, upload `Demo` media, embed it in `## Demo`, then mark
ready once (`Why`, `What`, `Demo`, and `Verification` in the PR body):

```bash
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/pr-XXXXXX")"
toolkit git-spice branch submit --draft --no-prompt --no-web --title "type(scope): outcome" --body-file "$SCRATCH/pr-body.md"
toolkit pr asset "$SCRATCH/before.png" "$SCRATCH/after.png" --markdown
# Embed printed markdown in ## Demo of "$SCRATCH/pr-body.md", then mark ready:
toolkit git-spice branch submit --no-draft --no-prompt --no-web --body-file "$SCRATCH/pr-body.md"
toolkit pr land --json   # or `toolkit ci wait --json` before merge authorization
```

Pass `--body-file` rather than `--body "$(cat ...)"` so worktree guards allow
it (`toolkit spice` accepts the same flags in Claude worktrees). Parallel
subagents must allocate an isolated `mktemp -d` — never share fixed `/tmp/*`
or root scratchpad filenames. Draft pushes run `draft-preflight`;
`toolkit git-spice stack submit --update-only --no-prompt` updates a stack.
Under Merge-Train-First, trusted ready PRs run fast pre-queue gates
(`ci/code-review` + `ci/merge-conflict`), not standalone heavy per-PR `verify`
(standalone PR verify is on demand via `CI_FULL_PR_VERIFY=1`). A green draft
preflight is not merge evidence; full combined CI runs once per coalesced Merge
Train on `merge-train/*`. Base PR metadata on the whole branch, not one commit.

## Submit once

Marking ready triggers pre-queue gates (`ci/code-review` + `ci/merge-conflict`);
each push restarts review/conflict checks and evicts an in-flight queue entry.

- Stay in draft until the checks in "Work locally" pass. Mark ready once, and
  batch review fixes into a single push.
- Do **not** rebase just because `main` advanced while queued — Hub's Merge
  Train rebases and assembles onto current `main` automatically. Rebase only
  if evicted with a merge conflict or CI failure.
- Land hub-registry edits (`packages/feature-flags/src/managed-flag-inventory.json`,
  `packages/ops-model/catalog-document.json` and `services.json`,
  `packages/version-catalog/src/catalog.json`) as their own small PRs so a
  feature PR does not re-run every dependent.
- A failure CI reports as inherited from main (check `toolkit ci explain <PR>`
  and the open incident the wait report names) is not yours to fix in the PR.
  Wait for main to recover (`toolkit ci wait --main --follow`), then restack
  with `toolkit git-spice` if evicted or running on-demand PR CI.

## Prove readiness

- Woodpecker is authoritative for CI. Each request has one blocking command;
  run it once and hold it as `~/AGENTS.md` describes for your harness:

  | Request                                  | Command                                 |
  | ---------------------------------------- | --------------------------------------- |
  | Wait for PR pre-queue / on-demand PR CI  | `toolkit ci wait <PR> --json`           |
  | Merge when ready / get green, then merge | `toolkit pr land <PR> --json`           |
  | Submit a git-spice stack atomically      | `toolkit merge submit --stack --atomic` |
  | Observe live Merge Train progress        | `toolkit merge trains --json`           |
  | Get main green / verify a merge on main  | `toolkit ci wait --main [--head <SHA>]` |
  | Wait until main is fixed                 | `toolkit ci wait --main --follow`       |
  | Watch a deployment                       | `toolkit deploy wait <ID>`              |

  Use `toolkit ci explain <PR>` for bounded failure evidence, `toolkit ci load`
  for capacity, and `toolkit ci timings` / `toolkit ci analyze` for workflow
  p50/p90 latency and critical-path bottlenecks. Long queues and builds are
  normal; elapsed time alone is not a failure.

- **Pipeline cancellation:** Stop your own superseded PR pipelines via
  `toolkit woodpecker pipeline stop <ID>`. Never cancel another session's PR
  pipeline or any `main` push pipeline without explicit user approval.

- Wait exits distinguish CI failure (1), errors (2), human intervention (3),
  head changes (4), PR ready but main red (5), timeout (6), and closed/merged
  PRs (7). `pr land` adds 0 for merged and 8 for a failed merge. If `main` or
  Delivery is red, follow `incident-response`: `toolkit incident take` when you
  caused it (mandatory), otherwise hold `toolkit incident wait` rather than
  duplicating recovery, and declare when nothing is open (`delivery-recovery`
  for Delivery). A timeout is not CI failure; a changed head requires a new
  wait; use `--until settled` for all blocking results. Full CLI and credential
  details live in `packages/toolkit/README.md`.
- Use `toolkit pr review list <PR> --json` for authors, priority, full feedback,
  and raw GitHub API commands. Do not infer CI status from GitHub Actions.
- Verify the exact PR head; a prior build or green sibling branch is no evidence.
- Source, CI, artifact publication, ArgoCD deployment, and live behavior are
  separate claims; report each independently. Name the extended-tier run
  (command and result) or state no affected workspace has extended steps.
- Before pushing a review fix, resolve or dismiss its thread with an audited
  reason. Never weaken a real gate, skip a test, or suppress an error.

Upload `Demo` media with `toolkit pr asset [PR] <path...> --markdown` (omitting
`PR` infers the open PR) and embed it in `## Demo` before marking ready (`.cast`
renders as an inline GIF; a dir with `index.html` uploads as a static demo site;
test counts stay in `## Verification`). Use stacked git-spice PRs only when each
branch is independently landable.

## Merge when authorized

Merge only when authorized via `toolkit pr land <PR> --json` (single PR) or
`toolkit merge submit --stack --atomic` (git-spice stack). Hub's Merge Train
coalesces up to 8 batches (`<=15` PRs), runs full combined CI on `merge-train/*`,
bisects on failure, and lands sequentially onto `main`. Watch live trains with
`toolkit merge trains --json` (never rebase merely because `main` moved while
queued; rebase only after conflict or CI eviction). For red-`main` recovery,
`--incident <INC-N>` requires active `main-ci` commandership. Never use
`gh pr merge --admin` as a routine bypass (only on explicit user instruction).

`toolkit git-spice submit`, `toolkit pr land`, `toolkit merge submit`, `toolkit merge wait`,
and `toolkit ci wait` automatically register PR ownership in `packages/agents`. Use
`toolkit pr claim <PR>` for parked or stacked PRs, `toolkit pr handoff <PR> --to <addr>`
to transfer custody, and load `pr-ownership` to audit or triage open PR orphans across Herdr.

## Close out

Before answering "are we done?" or ending, finish any remaining in-scope items:

- planned changes delivered; authorized PRs merged (others named with state);
  `## Demo` in the PR body and linked in the final report;
- new feature flags on in the intended live environment;
- uncertain improvements run as Hub Experiments (`experiments` skill): short
  trials finish through decision; multi-day trials stay `running` (`Not done`);
- Tracker `AI` issues for friction, inefficiency, automation, and debt filed or
  upvoted and named. Deterministic deployments in flight do not hold the chat.
