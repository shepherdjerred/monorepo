---
name: disk-cleanup
description: >
  Audit full-drive storage usage and safely reclaim disk space across Jerred's
  Windows, macOS, and Linux machines with zero data loss — covering batched
  dust scans, APFS/NTFS clone & hardlink accounting, transitive Herdr/agent
  Git worktree ownership verification, squash-merged PR detection, lossless
  rescue commits, Temp/cache triage, OrbStack/Docker Desktop virtual disks,
  Turborepo caches, and WSL2 compaction. Use when the user asks to "free up
  space", "clean up disk", "reclaim storage", check low disk, scan a drive
  with dust, sweep unused Git worktrees, compact WSL, or wipe/trim Docker or
  OrbStack disk space.
---

# Disk Cleanup

Account for the entire physical volume first, protect every live and
transitively owned checkout, preserve unique Git state with verified branches
or rescue refs before removing any directory, and separate zero-waste bloat
from warm caches or user data.

## Core Invariants

1. **Read-only accounting before any deletion:** Measure real physical free
   space (`df` / `diskutil apfs list` / `IO.DriveInfo`), cloud placeholders
   (iCloud Drive, OneDrive), TCC-hidden VM disks (macOS OrbStack), and all
   checkout sprawl roots before proposing or removing anything. Present
   full-drive accounting and before/after deltas in `duckdb -markdown` tables
   (never mental math or hand-drawn tables).
2. **Protect live work transitively:** Never remove a checkout owned by an open
   Herdr space (check **both** `mac-current` and `desktop` UIs), a live `hc`
   terminal or foreground CWD, a transitive Claude Code / Codex / Antigravity
   subagent or team, a live non-watcher OS/WSL process, a running
   Docker/OrbStack container bind mount, an open PR branch, a Git lock, a Herdr
   pool slot (`.herdr/worktrees/.pool/*`), an active Tend lease, or an open
   Tracker Forum notice. If the Central Agent Registry is unreachable (e.g.
   HTTP 502) or paginated/incomplete, **hold** ambiguous worktrees instead of
   assuming unowned.
3. **Zero data loss:** Preserve named branches in `.git` and verify every
   removed branch ref still resolves to its original SHA. Before removing any
   dirty or unmerged-detached worktree or standalone clone, create and verify a
   lossless rescue commit under `refs/rescue/cleanup-YYYYMMDD/*` in the main
   repository (capturing any multi-entry `git stash list` entries in order, or
   backing up modified files to `~/.local/state/disk-cleanup-patches/` when a
   `--shared` clone's alternate is missing). Before deleting archived packs
   during archive compaction, verify compact `git bundle` restores against the
   canonical repository and leave any failed shallow archive intact.
4. **Separate pure bloat from warm caches and user data:** Never delete
   installed games (Steam, Riot, XboxGames, `~/Games`), `LarpCity\cache` and
   `~/Git/larp` on Windows, macOS Aerial Wallpapers when `Shuffle All Aerials`
   is active, Docker build-cache volumes, or warm tool/package/shader caches
   (`~/.bun`, `mise`, `uv`, `pip`, `.gradle`, `.rustup`, `.nuget`,
   `.terraform.d`, `NVIDIA\DXCache`, Homebrew) without explicit user approval.
   Present opt-in candidates as a lettered menu (`A`, `B`, `C`...) with exact
   sizes and trade-offs.

## Workflow

### Phase 1: Batched Full-Drive Inventory (Read-Only)

Never run one unbounded `dust` over `/` or `C:\` on a multi-TB drive (it can
exhaust host RAM). Scan non-overlapping subtrees with `-d 1`/`-d 2` and `-X`
exclusions, and never run multiple heavy `dust` scans concurrently with
deletions. Account for APFS copy-on-write clones and NTFS hardlinks (e.g. Bun
`node_modules`, shared Git packs) — real recovery comes from before/after OS
free space, not nominal `dust` totals.

- **macOS & Linux (`macbook`, `karpathy`, `jobs`):** See
  [references/macos-linux.md](references/macos-linux.md) for `df`/`diskutil`,
  APFS snapshots, TCC-hidden OrbStack VM measurement, checkout sprawl roots
  (`~/.herdr/worktrees`, `.claude/worktrees`, `/private/tmp`, `$TMPDIR`,
  `~/.cache`, `~/.gemini/antigravity-cli/worktrees`, `~/.toolkit/`), and
  `.turbo/cache`.
- **Windows (`desktop`):** See
  [references/windows-wsl-docker.md](references/windows-wsl-docker.md) for
  batched `C:` / `AppData` / `Temp` / `.herdr` scans, WSL2 (`du -xh`), and
  Docker Desktop (`docker_data.vhdx`).

### Phase 2: Transitive Ownership Graph & Candidate Classification

Build the live protection set from **all** sources before classifying
candidates:

- **Herdr UI + `hc`:** Query `herdr-app ls` on both `mac-current` and `desktop`,
  plus `hc ls --all --json` and `hc get --json <addr>` (launch + foreground
  CWDs, recursively walking `parent` links).
- **Central Agent Registry & harness records:** Walk `toolkit agent ls --machine
  <host> --limit 200 --json` (`parentKey` edges from live roots plus any
  unended active/working/idle agent), `~/.local/state/agent-reporter/worktrees/*.json`,
  Claude `~/.claude/projects/*/*/subagents/agent-*.meta.json` and
  `~/.claude/teams/*/config.json`, Codex `~/.codex/state_5.sqlite`
  (`thread_spawn_edges` + `attached_thread_parent_id`) / session rollouts, and
  Antigravity `~/.gemini/antigravity-cli/worktrees/<conv-id>/*` (check parent
  `transcript.jsonl` recency).
- **OS & WSL processes without false positives:** Exclude only your own cleanup
  PID and detached `ppid=1` `git fsmonitor--daemon run` watchers (which
  otherwise falsely protect abandoned worktrees). Do **not** let a process with
  CWD `~` prefix-match worktrees under `~`, and do **not** let `~/git/monorepo`
  auto-protect unrelated nested `.claude/worktrees/*`.
- **External holds & cross-checks:** Open GitHub PRs (`gh pr list --state
  open`), running container bind mounts (`docker inspect` `.Mounts[].Source`),
  active `toolkit tend lease list --json`, open Tracker Forum notices,
  Git-locked worktrees, and `toolkit tend worktrees --verbose --json` (note
  that `tend` holds worktrees `<3d` old and does not see standalone clones in
  `~/.cache` or Temp; use `--worktree-min-age 0s` for wider dry runs and
  temporary `toolkit tend lease` entries to exclude kept paths, releasing
  temporary leases afterward).
- **Resolved-incident `hc` orphans:** Check `incident-inc-*` worktrees held
  only by idle `brim`/`muse` terminals against live `toolkit incident check
  --json` (exit code `10` means open incidents exist). Never kill terminals
  without user confirmation; surface closed-incident orphans as an explicit
  menu option.

Classify every unprotected candidate cleanly — **do not rely solely on
`git merge-base --is-ancestor`**, because GitHub squash merges leave local
branch tips outside `origin/main` ancestry:

- **Fast status & age:** Never run `git status --ignored=matching` across 100+
  worktrees (it walks `node_modules` and hangs). Use
  `git --no-optional-locks -c core.fsmonitor=false status --porcelain=v1` plus
  a shallow root `os.scandir` check for sensitive local files (`.env*`
  excluding `.env.example`, `*.tfstate*`, `*.sqlite*`, `*.db`, `*.pem`,
  `*.key`, `*.p12`, `*.dump`, `*.sql`, archives); reserve `--ignored=matching`
  for single-tree checks. Use `max(tend_age, dir_mtime)` for effective age and
  hold `<24h` checkouts unless explicitly authorized.

| Category | Verification | Safe Action |
| --- | --- | --- |
| Detached HEAD or named branch in `origin/main` | `merge-base --is-ancestor HEAD origin/main`, `dirty=0`, no in-progress Git op | Remove worktree (preserve named branch) |
| Squash-merged GitHub PR | `gh pr list --state all --head <branch> --json number,state,mergedAt` shows `MERGED`, `dirty=0` | Remove worktree (preserve branch ref) |
| Closed GitHub PR (clean) | `state == "CLOSED"`, `dirty=0` | Remove worktree (preserve branch ref — zero commits lost) |
| Dirty / unmerged-detached / standalone clone | Uncommitted changes or unmerged HEAD, unprotected | **Hold** until authorized; if approved, create verified `refs/rescue/cleanup-YYYYMMDD/*` commit first |
| Open PR / Herdr pool / live owner | Open PR, `.pool/*`, or in live ownership graph | **Always hold** |

### Phase 3: Coordinate & Execute

For `m`+ sweeps on a shared host (`karpathy`, `jobs`), open a scoped Tracker
Forum discussion (`toolkit forum post --kind discussion --scope host/<host>`)
before mutations and resolve it afterward.

- **Safe to execute once authorized to free space:** Proven-unused clean
  worktrees (detached/merged/closed with preserved branches), stale worktree
  metadata (`git worktree prune`), unregistered merged-PR clones, verified
  merged-PR Temp clones and Git bundles (`gh pr view` confirms `MERGED`),
  idle `$TMPDIR/media-file-activity-*` fixtures (after checking open handles),
  verified `origin/main` TARs, and `.dmp` crash dumps (keeping adjacent `.txt`
  reports).
- **Ask before touching (lettered menu `A`, `B`, `C`...):** Dirty/unmerged
  worktrees (even with rescue commits), resolved-incident `hc` terminal kills,
  OrbStack/Docker prunes or `docker_data.vhdx` wipes, Turborepo cache caps,
  WSL2 shutdown/compaction when services are running, large project caches
  (replay/training/benchmark caches), personal media/audio outputs, game
  installs (even duplicates), and warm caches.
- **Removal mechanics:** Refresh live Herdr/terminal protection and `git status`
  immediately before each removal, never run overlapping workers on the same
  worktree list, stop `git fsmonitor--daemon` if active, and remove with
  non-forced `git worktree remove` (preserving named branches). On Windows,
  delete `.gitignore`d `node_modules`/`.turbo` first via native Win32 `rmdir`
  so non-forced `git worktree remove` completes in seconds (see
  [references/windows-wsl-docker.md](references/windows-wsl-docker.md)).

### Phase 4: Verify & Report

1. Record exact host free space before and after each batch (real OS free
   space, not nominal `dust` totals) in a `duckdb -markdown` table.
2. Verify every open Herdr space folder still exists on both `mac-current` and
   `desktop` (`missing=[]`), every removed named branch still matches its
   original commit SHA, every created rescue ref resolves
   (`git for-each-ref refs/rescue/cleanup-YYYYMMDD/`), protected paths
   (LarpCity cache, games, warm caches/Docker volumes) remain intact, and the
   primary checkout is clean.
3. Resolve any scoped Tracker Forum thread (`--expected-revision <N>`).
4. List exact paths removed, paths held (with reason), and any remaining
   opt-in cleanup options with sizes and trade-offs.

## References

- macOS & Linux (`macbook`, `karpathy`, `jobs`), lossless Git rescue recipes,
  OrbStack & Turborepo trims: [references/macos-linux.md](references/macos-linux.md)
- Windows (`desktop`), NTFS worktree pitfalls, Temp triage, WSL2 compaction,
  and Docker Desktop wipe: [references/windows-wsl-docker.md](references/windows-wsl-docker.md)
