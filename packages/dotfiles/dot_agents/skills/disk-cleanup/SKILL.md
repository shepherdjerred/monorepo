---
name: disk-cleanup
description: >
  Audit full-drive storage usage and safely reclaim disk space across Git
  worktrees, standalone checkouts, OrbStack Docker caches/images, and Turborepo
  caches with zero data loss. Use when the user asks to "free up space", "clean
  up disk", "reclaim storage", runs `dust` to investigate low disk space, asks
  for a full-drive space accounting, or wants to sweep unused Git worktrees
  while preserving open Herdr spaces, transitive subagent checkouts, and unique
  local work.
---

# Disk Cleanup

Account for the entire physical volume first, protect every live and
transitively owned checkout, preserve unique Git state with verified rescue
refs before removing any directory, and separate zero-waste bloat from warm
cache trims.

Read [references/audit-and-cleanup.md](references/audit-and-cleanup.md) for the
exact inspection commands, protection-graph queries, lossless rescue-commit
recipe, and OrbStack/Turbo trim commands.

## Core invariants

1. **Read-only accounting before any deletion.** Measure real physical free
   space (`df`, `diskutil apfs list`, APFS snapshots), TCC-hidden VM disks
   (`~/OrbStack`, `docker --context orbstack system df -v`), and all checkout
   sprawl roots before proposing or removing anything.
2. **Protect live work transitively.** Never delete a checkout owned by an open
   Herdr space (check **both** `mac-current` and `desktop` UIs), a live `hc`
   terminal or foreground cwd, a transitive Claude Code / Codex / Antigravity
   subagent or team, a live non-watcher process, an open PR branch, a Git lock,
   an active Tend lease, or an open Tracker Forum notice.
3. **Zero data loss.** Keep named branches in `.git`. Before removing any dirty
   or unmerged-detached worktree or standalone clone, create and verify a
   lossless rescue commit under `refs/rescue/cleanup-YYYYMMDD/*` in the main
   repository. If a `--shared` clone's alternate is missing, back up modified
   files to `~/.local/state/disk-cleanup-patches/` before deletion.
4. **Separate pure bloat from warm caches.** Never blindly prune Docker local
   volumes (often intentional Rust/Bun/NuGet build caches) or warm host caches
   without explicit approval. Present a lettered menu (`A`, `B`, `C`…) showing
   exact sizes and trade-offs.

## Workflow

### Phase 1: Full-drive accounting (read-only)

1. Check real container capacity, free space, and snapshots (`df -h
   /System/Volumes/Data`, `diskutil apfs list`, `diskutil apfs listSnapshots`).
2. Check **TCC-hidden OrbStack storage**: macOS blocks `dust`/`du` from
   `~/Library/Group Containers/HUAQ24HBR6.dev.orbstack`. Measure it via
   `df -h ~/OrbStack`, `orb list`, `docker --context orbstack system df -v`,
   and `docker --context orbstack buildx du` across every builder.
3. Scan all checkout/temp sprawl pools with `dust` (and remember APFS clones
   make `dust` totals exceed physical usage — actual recovery comes from `df`
   before/after):
   - `~/.herdr/worktrees/*` and `~/git/monorepo/.claude/worktrees`
   - `/private/tmp`, `$TMPDIR` (`/private/var/folders/.../T`), and `~/.cache`
     (many standalone clones live here and are invisible to `toolkit tend`)
   - `~/.gemini/antigravity-cli/worktrees` and `~/.toolkit/` (`projection-*`,
     `takeovers/`, `mc/`, `brim-sync/`)
4. Measure major non-checkout pools (`monorepo/.turbo/cache`, `~/.tart`,
   `~/.gradle`, `~/Library/Caches`, `~/.bun/install/cache`, `~/.local/share`).
5. Present the full-drive accounting in `duckdb -markdown` tables (never mental
   math or hand-drawn tables).

### Phase 2: Protection graph and classification

Build the live protection set before classifying candidates (see
[references/audit-and-cleanup.md](references/audit-and-cleanup.md) for the
exact queries):

- **Herdr UI + `hc`:** query `herdr-app ls` on both `mac-current` and
  `desktop`, plus `hc ls --all --json` and `hc get --json` (launch + foreground
  cwds).
- **Processes without watcher noise:** run `lsof` excluding only `ppid=1`
  `git fsmonitor--daemon run` watchers, which otherwise falsely protect every
  worktree.
- **Main-repo boundary:** protect `~/git/monorepo`, but do **not** let it
  auto-expand nested protection onto unrelated `.claude/worktrees/*`; protect
  nested `.claude` trees from their own direct or transitive ownership.
- **Transitive agents:** walk `toolkit agent ls`, Claude
  `~/.claude/projects/*/*/subagents/agent-*.meta.json` and `~/.claude/teams/`,
  and Codex `~/.codex/state_5.sqlite` (`thread_spawn_edges` +
  `attached_thread_parent_id`).
- **External holds:** open GitHub PR branches (`gh pr list --state open`),
  active `toolkit tend lease list --json`, and open Tracker Forum notices.
- **Resolved-incident `hc` orphans:** check `incident-inc-*` worktrees held
  only by idle `brim`/`muse` terminals against live `toolkit incident check
  --json` (exit code `10` means open incidents exist). Never kill terminals
  without user confirmation; surface resolved-incident orphans as an explicit
  menu option.
- **Fast status & age checks:** never run `git status --ignored=matching`
  across hundreds of worktrees (walks `node_modules` and hangs). Use
  `git --no-optional-locks -c core.fsmonitor=false status --porcelain=v1` plus
  a fast top-level scan for sensitive local data (`.env*`, `*.sqlite*`, `*.db`,
  `*.pem`, `*.key`). Use `max(tend_age, dir_mtime)` so prior `node_modules`
  sweeps do not disguise old retired checkouts as new. Keep `<24h` checkouts.

### Phase 3: Coordinate and execute

For `m`+ sweeps on a shared host (`karpathy`, `jobs`), open a scoped Tracker
Forum discussion (`toolkit forum post --kind discussion --scope host/<host>`)
before mutations and resolve it afterward.

1. **Unused registered worktrees (`>=24h`, unprotected):** refresh liveness
   before each batch, save verified `refs/rescue/cleanup-YYYYMMDD/*` commits
   for any dirty or unmerged-detached tree, run `git fsmonitor--daemon stop`,
   and remove with `git worktree remove`.
2. **Retired standalone clones (`~/.cache`, `/private/tmp`, `$TMPDIR`):**
   re-check open files, Forum holds, and open PRs; snapshot/fetch any dirty or
   unshared commit into `refs/rescue/cleanup-YYYYMMDD/sa-*` via a temporary
   export ref before deleting.
3. **Authorized cache / Docker / orphan sweeps:**
   - **OrbStack:** inspect volumes first; prune only unused images
     (`--filter "until=24h"` + dangling) and cap the default `--builder
     orbstack` Buildx cache (`--max-used-space`) while leaving cache volumes
     and experimental builders untouched.
   - **Turborepo `.turbo/cache`:** do **not** rely on `TURBO_CACHE_MAX_SIZE`
     on a fast task — Turbo evicts in a background thread that dies as soon as
     the task exits. Evict oldest complete `<hash>` triplets (`.tar.zst`,
     `-meta.json`, `-manifest.json`) by `mtime` down to the target cap,
     skipping entries modified within the last 10 minutes.
   - **Resolved-incident `hc` terminals:** only after user approval, re-verify
     against live `toolkit incident check --json` and open UI panes, close via
     `hc kill` + `hc rm`, then rescue-and-remove their worktrees.

### Phase 4: Verify and report

1. Re-run `df -h /System/Volumes/Data` and `diskutil apfs list` for real
   physical GiB reclaimed.
2. Verify every open Herdr space folder still exists on both `mac-current` and
   `desktop` (`missing=[]`), every created rescue ref resolves
   (`git for-each-ref refs/rescue/cleanup-YYYYMMDD/`), and preserved Docker
   volumes / caches remain intact.
3. Resolve the Tracker Forum thread (`--expected-revision <N>`).
4. Report before/after free space, counts removed/rescued, remaining top
   buckets, and any remaining opt-in cleanup options in `duckdb -markdown`.
